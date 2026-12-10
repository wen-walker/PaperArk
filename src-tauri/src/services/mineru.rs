use serde::{Deserialize, Serialize};
use std::io::Read;
use std::time::{Duration, Instant};
use tauri::Emitter;

const MINERU_API_BASE: &str = "https://mineru.net/api/v4";
const POLL_INTERVAL_MS: u64 = 5000;
const MAX_POLL_ATTEMPTS: u32 = 120; // ~10 min

/// Verify network access and authentication without creating an extraction job.
pub async fn test_connection(api_key: &str) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| "无法初始化网络连接".to_string())?;
    let url = format!(
        "{}/extract-results/batch/00000000-0000-0000-0000-000000000000",
        MINERU_API_BASE
    );
    let response = client
        .get(url)
        .bearer_auth(api_key)
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() {
                "连接超时，请检查网络后重试".to_string()
            } else if error.is_connect() {
                "无法连接 MinerU，请检查网络或代理设置".to_string()
            } else {
                format!("连接失败：{}", error)
            }
        })?;

    let status = response.status().as_u16();
    if status == 401 || status == 403 {
        return Err("API Key 无效或没有访问权限".to_string());
    }
    if status == 429 {
        return Err("请求受限：请检查账户额度或稍后重试".to_string());
    }
    if status >= 500 {
        return Err("MinerU 服务暂时不可用，请稍后重试".to_string());
    }

    // MinerU commonly returns HTTP 200 plus an application-level code.
    let body = response.text().await.unwrap_or_default();
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(&body) {
        let code = value
            .get("code")
            .and_then(|value| value.as_i64())
            .unwrap_or_default();
        let message = value
            .get("msg")
            .and_then(|value| value.as_str())
            .unwrap_or_default()
            .to_lowercase();
        let auth_message = message.contains("token")
            || message.contains("auth")
            || message.contains("unauthorized")
            || message.contains("鉴权")
            || message.contains("密钥");
        if code == 401 || code == 403 || auth_message {
            return Err("API Key 无效或没有访问权限".to_string());
        }
    }

    Ok("连接正常，API Key 验证通过".to_string())
}

// ── Request ──

#[derive(Debug, serde::Serialize)]
struct FileUrlBatchRequest {
    files: Vec<FileEntry>,
    model_version: String,
}

#[derive(Debug, serde::Serialize)]
struct FileEntry {
    name: String,
}

// ── Response types ──

#[derive(Debug, Deserialize)]
struct ApiResponse<T> {
    #[allow(dead_code)]
    code: i32,
    #[allow(dead_code)]
    msg: Option<String>,
    data: Option<T>,
}

#[derive(Debug, Deserialize)]
struct BatchCreateData {
    batch_id: String,
    file_urls: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct BatchResultData {
    #[allow(dead_code)]
    batch_id: String,
    extract_result: Vec<ExtractResultItem>,
}

#[derive(Debug, Deserialize)]
struct ExtractResultItem {
    #[allow(dead_code)]
    file_name: String,
    state: String,
    #[allow(dead_code)]
    err_msg: Option<String>,
    full_zip_url: Option<String>,
}

// ── Parsed content item ──

#[derive(Debug, Deserialize)]
pub struct ContentItem {
    #[serde(rename = "type", default)]
    pub content_type: String,
    #[serde(default)]
    pub text: String,
    pub bbox: Option<[f64; 4]>,
    pub page_idx: Option<i32>,
    #[serde(alias = "text_level", default)]
    pub level: i32,
    #[serde(default)]
    pub page_width: f64,
    #[serde(default)]
    pub page_height: f64,
    /// Block index within the page (reading order from layout.json).
    #[serde(default)]
    pub index: i32,
    /// Structured content JSON (table HTML, equation LaTeX, image path, etc.).
    /// Stored as a JSON string for flexible frontend rendering.
    #[serde(default)]
    pub content: Option<String>,
}

impl ContentItem {
    /// Normalise MinerU content_type to one of the PaperSegment type strings.
    pub fn seg_type(&self) -> &'static str {
        match self.content_type.as_str() {
            "title" | "section-header" | "section_header" | "doc_title" | "paragraph_title" => {
                "title"
            }
            "table" => "table",
            "figure" | "image" | "picture" | "image_body" => "figure",
            "equation" | "formula" | "interline_equation" | "inline_equation" => "equation",
            _ => "text",
        }
    }
}

/// Extracted image from the zip.
pub struct ExtractedImage {
    pub path: String,
    pub bytes: Vec<u8>,
}

/// Parsed result from MinerU zip.
pub struct ExtractionResult {
    pub markdown: String,
    pub items: Vec<ContentItem>,
    pub images: Vec<ExtractedImage>,
    /// Raw layout.json bytes for local persistence.
    pub layout_raw: Option<Vec<u8>>,
}

// ── layout.json parsing (preferred: has page_size + bbox in same coordinate space) ──

#[derive(Debug, Deserialize)]
struct LayoutRoot {
    pdf_info: Vec<LayoutPage>,
}

#[derive(Debug, Deserialize)]
struct LayoutPage {
    page_size: Option<[f64; 2]>,
    page_idx: Option<i32>,
    #[serde(default)]
    para_blocks: Vec<LayoutBlock>,
}

#[derive(Debug, Deserialize)]
struct LayoutBlock {
    bbox: [f64; 4],
    #[serde(rename = "type")]
    block_type: String,
    #[serde(default)]
    level: i32,
    #[serde(default)]
    lines: Vec<LayoutLine>,
    #[serde(default)]
    blocks: Vec<LayoutBlock>, // nested for image blocks
    /// Whether this block should be merged with the previous one (paragraph continuation).
    #[serde(default)]
    merge_prev: bool,
    /// Block index within the page (reading order).
    #[serde(default)]
    index: i32,
}

#[derive(Debug, Deserialize)]
struct LayoutLine {
    #[serde(default)]
    spans: Vec<LayoutSpan>,
}

#[derive(Debug, Deserialize)]
struct LayoutSpan {
    #[serde(rename = "type", default)]
    span_type: String,
    #[serde(default)]
    content: String,
    #[serde(default)]
    html: Option<String>,
    #[serde(default)]
    image_path: Option<String>,
}

/// Helper: ensure image path has `images/` prefix.
fn fix_image_path(p: &str) -> String {
    if p.starts_with("images/") {
        p.to_string()
    } else {
        format!("images/{}", p)
    }
}

impl LayoutBlock {
    fn extract_text(&self) -> String {
        // Text blocks: concatenate spans from lines
        let text: String = self
            .lines
            .iter()
            .flat_map(|l| l.spans.iter())
            .filter(|s| !s.content.is_empty())
            .map(|s| s.content.clone())
            .collect::<Vec<_>>()
            .join("");
        if !text.is_empty() {
            return text;
        }
        // Image blocks: get image_path from nested blocks
        for nested in &self.blocks {
            for line in &nested.lines {
                for span in &line.spans {
                    if let Some(ref path) = span.image_path {
                        return path.clone();
                    }
                }
            }
        }
        String::new()
    }

    /// Extract plain text from this block (for the `text` column).
    /// Wraps inline equation spans in `$...$` so the frontend can render them with KaTeX.
    fn extract_plain_text(&self) -> String {
        let text: String = self
            .lines
            .iter()
            .flat_map(|l| l.spans.iter())
            .filter(|s| !s.content.is_empty())
            .map(|s| {
                let c = s.content.clone();
                match s.span_type.as_str() {
                    "inline_equation" => format!("${}$", c),
                    "interline_equation" => format!("$${}$$", c),
                    _ => c,
                }
            })
            .collect::<Vec<_>>()
            .join("");
        if !text.is_empty() {
            return text;
        }
        // For image/table blocks without direct text, look in nested blocks
        for nested in &self.blocks {
            for line in &nested.lines {
                for span in &line.spans {
                    if let Some(ref path) = span.image_path {
                        return path.clone();
                    }
                    if !span.content.is_empty() {
                        return span.content.clone();
                    }
                }
            }
        }
        String::new()
    }

    /// Extract structured content JSON for rich rendering (table HTML, equation LaTeX, etc.).
    fn extract_structured_content(&self) -> Option<String> {
        match self.block_type.as_str() {
            "table" => {
                let mut table_html: Option<String> = None;
                let mut table_caption: Option<String> = None;
                let mut table_image: Option<String> = None;
                for nested in &self.blocks {
                    match nested.block_type.as_str() {
                        "table_body" => {
                            for line in &nested.lines {
                                for span in &line.spans {
                                    if span.span_type == "table" {
                                        // Prefer html field; fall back to content
                                        table_html = span
                                            .html
                                            .clone()
                                            .or(Some(span.content.clone()))
                                            .filter(|s| !s.is_empty());
                                    }
                                    if let Some(ref img) = span.image_path {
                                        table_image = Some(fix_image_path(img));
                                    }
                                }
                            }
                        }
                        "table_caption" => {
                            let cap: String = nested
                                .lines
                                .iter()
                                .flat_map(|l| l.spans.iter())
                                .filter(|s| !s.content.is_empty())
                                .map(|s| s.content.clone())
                                .collect::<Vec<_>>()
                                .join("");
                            if !cap.is_empty() {
                                table_caption = Some(cap);
                            }
                        }
                        _ => {}
                    }
                }
                if table_html.is_some() || table_caption.is_some() || table_image.is_some() {
                    serde_json::to_string(&serde_json::json!({
                        "html": table_html,
                        "caption": table_caption,
                        "image_path": table_image,
                    }))
                    .ok()
                } else {
                    None
                }
            }
            "image" | "figure" | "image_body" => {
                // First check nested blocks (image_body inside image)
                let image_path = self
                    .blocks
                    .iter()
                    .flat_map(|b| b.lines.iter())
                    .flat_map(|l| l.spans.iter())
                    .find_map(|s| s.image_path.clone());
                // Fallback: check the block's own lines/spans
                let image_path = image_path
                    .or_else(|| {
                        self.lines
                            .iter()
                            .flat_map(|l| l.spans.iter())
                            .find_map(|s| s.image_path.clone())
                    })
                    .map(|p| fix_image_path(&p));
                image_path.map(|p| serde_json::json!({"image_path": p}).to_string())
            }
            "interline_equation" => {
                let mut latex = None;
                let mut image_path = None;
                for line in &self.lines {
                    for span in &line.spans {
                        if span.span_type == "interline_equation" || span.span_type == "equation" {
                            if !span.content.is_empty() {
                                latex = Some(span.content.clone());
                            }
                            image_path = span.image_path.clone().map(|p| fix_image_path(&p));
                        }
                    }
                }
                if latex.is_some() || image_path.is_some() {
                    serde_json::to_string(&serde_json::json!({
                        "latex": latex,
                        "image_path": image_path,
                    }))
                    .ok()
                } else {
                    None
                }
            }
            "equation" | "formula" => {
                let latex = self
                    .lines
                    .iter()
                    .flat_map(|l| l.spans.iter())
                    .find(|s| !s.content.is_empty())
                    .map(|s| s.content.clone());
                let image_path = self
                    .lines
                    .iter()
                    .flat_map(|l| l.spans.iter())
                    .find_map(|s| s.image_path.clone())
                    .map(|p| fix_image_path(&p));
                if latex.is_some() || image_path.is_some() {
                    serde_json::to_string(&serde_json::json!({
                        "latex": latex,
                        "image_path": image_path,
                    }))
                    .ok()
                } else {
                    None
                }
            }
            _ => None, // text, title, etc. — no structured content needed
        }
    }
}

fn parse_layout_json(raw: &[u8]) -> Result<Vec<ContentItem>, String> {
    let root: LayoutRoot =
        serde_json::from_slice(raw).map_err(|e| format!("layout.json 解析失败: {}", e))?;

    // Helper struct for accumulating merged paragraphs.
    struct PendingSeg {
        index: i32,
        content_type: String,
        text: String,
        bbox: [f64; 4],
        level: i32,
        structured_content: Option<String>,
    }

    let mut items = Vec::new();

    for page in &root.pdf_info {
        let pw = page.page_size.map(|s| s[0]).unwrap_or(595.0);
        let ph = page.page_size.map(|s| s[1]).unwrap_or(842.0);
        let page_idx = page.page_idx.unwrap_or(0);

        let mut pending: Option<PendingSeg> = None;

        let flush = |pending: &mut Option<PendingSeg>,
                     items: &mut Vec<ContentItem>,
                     page_idx: i32,
                     pw: f64,
                     ph: f64| {
            if let Some(seg) = pending.take() {
                log::debug!(
                    "  seg page={} idx={} type={} bbox={:?} text=\"{:.40}\"",
                    page_idx,
                    seg.index,
                    seg.content_type,
                    seg.bbox,
                    seg.text
                );
                items.push(ContentItem {
                    content_type: seg.content_type,
                    text: seg.text,
                    bbox: Some(seg.bbox),
                    page_idx: Some(page_idx),
                    level: seg.level,
                    page_width: pw,
                    page_height: ph,
                    index: seg.index,
                    content: seg.structured_content,
                });
            }
        };

        for block in &page.para_blocks {
            let block_type = block.block_type.as_str();

            // Filter out non-content blocks
            if matches!(block_type, "header" | "footer" | "page_number") {
                continue;
            }

            let text = block.extract_plain_text();
            if text.is_empty() {
                continue;
            }

            let content_type = match block_type {
                "title" | "section-header" | "section_header" | "doc_title" | "paragraph_title" => {
                    "title"
                }
                "image" | "figure" | "image_body" => "figure",
                "table" => "table",
                "equation" | "formula" | "interline_equation" | "inline_equation" => "equation",
                _ => "text",
            };

            let mut structured_content = block.extract_structured_content();

            // If the text is just an image filename, reclassify as figure
            let is_image_filename = text.ends_with(".jpg")
                || text.ends_with(".png")
                || text.ends_with(".jpeg")
                || text.ends_with(".webp")
                || text.ends_with(".bmp");
            let content_type = if content_type == "text" && is_image_filename {
                // Ensure we have structured content with the image path
                if structured_content.is_none() {
                    structured_content =
                        Some(serde_json::json!({"image_path": fix_image_path(&text)}).to_string());
                }
                "figure"
            } else {
                content_type
            };

            // Handle merge_prev: accumulate text into the previous block
            if block.merge_prev {
                if let Some(ref mut p) = pending {
                    p.text.push_str(&text);
                    // Expand bbox to include this block
                    p.bbox[2] = p.bbox[2].max(block.bbox[2]);
                    p.bbox[3] = p.bbox[3].max(block.bbox[3]);
                    continue;
                }
            }

            // Flush previous pending segment
            flush(&mut pending, &mut items, page_idx, pw, ph);

            pending = Some(PendingSeg {
                index: block.index,
                content_type: content_type.to_string(),
                text,
                bbox: block.bbox,
                level: block.level,
                structured_content,
            });
        }

        // Flush last segment on this page
        flush(&mut pending, &mut items, page_idx, pw, ph);
    }

    log::info!("解析 layout.json: {} 个段落", items.len());
    Ok(items)
}

// ── content_list.json v1/v2 fallback parsing ──

/// Wrapper for when content_list.json wraps items in an object.
#[derive(Debug, Deserialize)]
struct ContentListWrapper {
    items: Vec<ContentItem>,
}

#[derive(Debug, Deserialize)]
struct ContentItemV2 {
    #[serde(rename = "type")]
    content_type: String,
    #[serde(default)]
    content: serde_json::Value,
    bbox: Option<[f64; 4]>,
    #[serde(default)]
    page_idx: Option<i32>,
}

impl ContentItemV2 {
    fn extract_text(&self) -> String {
        if let Some(content_texts) = self
            .content
            .get("title_content")
            .or_else(|| self.content.get("paragraph_content"))
            .and_then(|v| v.as_array())
        {
            return content_texts
                .iter()
                .filter_map(|c| c.get("content").and_then(|t| t.as_str()))
                .collect::<Vec<&str>>()
                .join("");
        }
        String::new()
    }

    fn extract_level(&self) -> i32 {
        self.content
            .get("level")
            .and_then(|v| v.as_i64())
            .unwrap_or(0) as i32
    }
}

impl From<ContentItemV2> for ContentItem {
    fn from(v2: ContentItemV2) -> Self {
        let text = v2.extract_text();
        let level = v2.extract_level();
        ContentItem {
            content_type: v2.content_type,
            text,
            bbox: v2.bbox,
            page_idx: v2.page_idx,
            level,
            page_width: 0.0,
            page_height: 0.0,
            index: 0,
            content: None,
        }
    }
}

/// Parse content_list.json bytes, handling multiple MinerU formats:
/// - v1: flat array `[{type, text, bbox, page_idx}, ...]`
/// - v2: nested pages `[[{type, content: {...}, bbox}, ...], ...]`
/// - wrapped: `{"items": [...]}`
fn parse_content_list(raw: &[u8]) -> Result<Vec<ContentItem>, String> {
    // Attempt 1: direct flat array (v1 format — most common)
    if let Ok(items) = serde_json::from_slice::<Vec<ContentItem>>(raw) {
        if !items.is_empty() {
            log::info!("解析 content_list.json (flat array v1): {} 项", items.len());
            return Ok(items);
        }
    }
    // Attempt 2: nested pages array (v2 format)
    if let Ok(pages) = serde_json::from_slice::<Vec<Vec<ContentItemV2>>>(raw) {
        let items: Vec<ContentItem> = pages
            .into_iter()
            .enumerate()
            .flat_map(|(page_idx, page_items)| {
                page_items.into_iter().map(move |mut item| {
                    if item.page_idx.is_none() {
                        item.page_idx = Some(page_idx as i32);
                    }
                    ContentItem::from(item)
                })
            })
            .collect();
        if !items.is_empty() {
            log::info!("解析 content_list.json (nested v2): {} 项", items.len());
            return Ok(items);
        }
    }
    // Attempt 3: {"items": [...]} wrapper
    if let Ok(wrapper) = serde_json::from_slice::<ContentListWrapper>(raw) {
        log::info!(
            "解析 content_list.json (wrapped): {} 项",
            wrapper.items.len()
        );
        return Ok(wrapper.items);
    }
    // Attempt 4: generic JSON with key discovery
    let value: serde_json::Value = serde_json::from_slice(raw)
        .map_err(|e| format!("content_list.json 不是有效的 JSON: {}", e))?;
    if let Some(_arr) = value.as_array() {
        return serde_json::from_value::<Vec<ContentItem>>(value.clone())
            .map_err(|e| format!("无法解析 content_list 数组元素: {}", e));
    }
    if let Some(obj) = value.as_object() {
        for key in &["items", "results", "data", "content", "elements"] {
            if let Some(inner) = obj.get(*key) {
                if let Ok(items) = serde_json::from_value::<Vec<ContentItem>>(inner.clone()) {
                    log::info!("解析 content_list.json (key='{}'): {} 项", key, items.len());
                    return Ok(items);
                }
            }
        }
    }
    Err("content_list.json 格式无法识别：不是数组也不包含已知的包裹键".into())
}

// ── Progress event ──

#[derive(Debug, Clone, Serialize)]
pub struct ExtractionProgress {
    pub stage: String,     // "submitting" | "polling" | "downloading"
    pub percent: u32,      // 0-100
    pub message: String,   // Human-readable status
    pub elapsed_secs: u64, // Seconds since extraction started
}

// ── Client ──

pub struct MinerUClient {
    api_key: String,
    client: reqwest::Client,
}

impl MinerUClient {
    pub fn new(api_key: String) -> Self {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(300))
            .danger_accept_invalid_certs(true) // some CDNs may have SSL issues
            .build()
            .expect("Failed to create HTTP client");
        Self { api_key, client }
    }

    fn auth_header(&self) -> String {
        format!("Bearer {}", self.api_key)
    }

    /// Step 1: Create batch + get OSS upload URL, then upload the PDF.
    /// Returns the batch_id.
    async fn submit_and_upload(
        &self,
        pdf_path: &std::path::Path,
        app: &tauri::AppHandle,
        start: Instant,
    ) -> Result<String, String> {
        let filename = pdf_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("document.pdf");

        // 1a. Create batch to get OSS upload URL
        let create_url = format!("{}/file-urls/batch", MINERU_API_BASE);
        let body = FileUrlBatchRequest {
            files: vec![FileEntry {
                name: filename.to_string(),
            }],
            model_version: "vlm".to_string(),
        };

        let resp = self
            .client
            .post(&create_url)
            .header("Authorization", self.auth_header())
            .header("Content-Type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("创建批次失败: {}", e))?;

        let api_resp: ApiResponse<BatchCreateData> = resp
            .json()
            .await
            .map_err(|e| format!("解析批次响应失败: {}", e))?;

        let data = api_resp
            .data
            .ok_or_else(|| "批次响应缺少 data".to_string())?;
        let batch_id = data.batch_id;
        let upload_url = data
            .file_urls
            .into_iter()
            .next()
            .ok_or_else(|| "未获取到上传 URL".to_string())?;

        log::info!("Batch {} created, uploading PDF...", batch_id);
        let _ = app.emit(
            "extraction-progress",
            ExtractionProgress {
                stage: "submitting".into(),
                percent: 5,
                message: "正在上传 PDF...".into(),
                elapsed_secs: start.elapsed().as_secs(),
            },
        );

        // 1b. Upload PDF to OSS (CRITICAL: no Content-Type header!)
        let pdf_bytes = std::fs::read(pdf_path).map_err(|e| format!("读取 PDF 失败: {}", e))?;

        let upload_resp = self
            .client
            .put(&upload_url)
            .body(pdf_bytes)
            .send()
            .await
            .map_err(|e| format!("上传 PDF 到 OSS 失败: {}", e))?;

        if !upload_resp.status().is_success() {
            return Err(format!("OSS 上传失败 (HTTP {})", upload_resp.status()));
        }

        log::info!("PDF uploaded to OSS, batch_id={}", batch_id);
        let _ = app.emit(
            "extraction-progress",
            ExtractionProgress {
                stage: "submitting".into(),
                percent: 10,
                message: "PDF 上传完成，等待解析...".into(),
                elapsed_secs: start.elapsed().as_secs(),
            },
        );
        Ok(batch_id)
    }

    /// Step 2: Poll batch results until done.
    async fn poll_batch(
        &self,
        batch_id: &str,
        app: &tauri::AppHandle,
        start: Instant,
    ) -> Result<String, String> {
        let status_url = format!("{}/extract-results/batch/{}", MINERU_API_BASE, batch_id);

        for attempt in 0..MAX_POLL_ATTEMPTS {
            tokio::time::sleep(Duration::from_millis(POLL_INTERVAL_MS)).await;

            let elapsed = start.elapsed().as_secs();
            // Progress: 10% + (attempt / 20) * 80%, max at 90%
            let poll_pct = 10u32 + ((attempt as u32).min(20) * 80 / 20);
            let _ = app.emit(
                "extraction-progress",
                ExtractionProgress {
                    stage: "polling".into(),
                    percent: poll_pct,
                    message: format!("MinerU 解析中...已等待 {} 秒", elapsed),
                    elapsed_secs: elapsed,
                },
            );

            let resp = self
                .client
                .get(&status_url)
                .header("Authorization", self.auth_header())
                .send()
                .await
                .map_err(|e| format!("查询批次状态失败: {}", e))?;

            let api_resp: ApiResponse<BatchResultData> = resp
                .json()
                .await
                .map_err(|e| format!("解析批次状态失败: {}", e))?;

            let data = api_resp
                .data
                .ok_or_else(|| "批次状态响应缺少 data".to_string())?;

            if data.extract_result.is_empty() {
                log::debug!("Batch {} poll {}: no results yet", batch_id, attempt + 1);
                continue;
            }

            let item = &data.extract_result[0];
            match item.state.as_str() {
                "done" => {
                    let zip_url = item
                        .full_zip_url
                        .as_ref()
                        .ok_or_else(|| "任务完成但缺少下载链接".to_string())?;
                    log::info!(
                        "Batch {} done after {} polls, zip_url={}",
                        batch_id,
                        attempt + 1,
                        zip_url
                    );
                    return Ok(zip_url.clone());
                }
                "failed" => {
                    let err = item.err_msg.as_deref().unwrap_or("未知错误");
                    return Err(format!("MinerU 解析失败: {}", err));
                }
                _ => {
                    log::debug!(
                        "Batch {} poll {}: state={}",
                        batch_id,
                        attempt + 1,
                        item.state
                    );
                }
            }
        }

        Err(format!(
            "解析超时（{} 次轮询，约 {} 分钟）",
            MAX_POLL_ATTEMPTS,
            MAX_POLL_ATTEMPTS as u64 * POLL_INTERVAL_MS / 60000
        ))
    }

    /// Step 3: Download result zip, save to local disk, then parse.
    async fn download_and_parse(
        &self,
        zip_url: &str,
        zip_save_path: Option<&std::path::Path>,
    ) -> Result<ExtractionResult, String> {
        let bytes = self
            .client
            .get(zip_url)
            .send()
            .await
            .map_err(|e| format!("下载结果 zip 失败: {}", e))?
            .bytes()
            .await
            .map_err(|e| format!("读取结果 zip 失败: {}", e))?;

        // Save the original ZIP to the library for backup / re-extraction
        if let Some(path) = zip_save_path {
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).ok();
            }
            if let Err(e) = std::fs::write(path, &bytes) {
                log::warn!("保存原始 ZIP 失败 ({}): {}", path.display(), e);
            } else {
                log::info!("原始 ZIP 已保存至 {}", path.display());
            }
        }

        let cursor = std::io::Cursor::new(bytes);
        let mut archive =
            zip::ZipArchive::new(cursor).map_err(|e| format!("解压 zip 失败: {}", e))?;

        let mut markdown = String::new();
        let mut layout_raw: Option<Vec<u8>> = None;
        let mut content_list_raw: Option<Vec<u8>> = None;
        let mut images: Vec<ExtractedImage> = Vec::new();

        for i in 0..archive.len() {
            let mut file = archive
                .by_index(i)
                .map_err(|e| format!("读取 zip 条目失败: {}", e))?;
            let name = file.name().to_string();

            // Skip directory entries
            if file.is_dir() {
                continue;
            }

            // Check for image files (by path or extension)
            let is_image = name.starts_with("images/")
                || name.ends_with(".jpg")
                || name.ends_with(".jpeg")
                || name.ends_with(".png")
                || name.ends_with(".webp")
                || name.ends_with(".bmp");

            if is_image && !name.contains("content_list") && !name.contains("layout") {
                let mut img_bytes = Vec::new();
                file.read_to_end(&mut img_bytes)
                    .map_err(|e| format!("读取图片 {} 失败: {}", name, e))?;
                log::info!("找到图片: {} ({} 字节)", name, img_bytes.len());
                images.push(ExtractedImage {
                    path: name,
                    bytes: img_bytes,
                });
            } else if name.contains("layout") && name.ends_with(".json") {
                let mut raw = Vec::new();
                file.read_to_end(&mut raw)
                    .map_err(|e| format!("读取 {} 失败: {}", name, e))?;
                log::info!("找到 layout.json: {} ({} 字节)", name, raw.len());
                layout_raw = Some(raw);
            } else if name.contains("content_list") && name.ends_with(".json") {
                let is_v2 = name.contains("v2") || name.contains("_v2");
                // Prefer v1 format (simpler flat structure). Only use v2 as fallback.
                if content_list_raw.is_some() && is_v2 {
                    log::info!("跳过 content_list v2（已有 v1 版本）: {}", name);
                    continue;
                }
                let mut raw = Vec::new();
                file.read_to_end(&mut raw)
                    .map_err(|e| format!("读取 {} 失败: {}", name, e))?;
                let byte_count = raw.len();
                content_list_raw = Some(raw);
                log::info!("找到 content_list.json: {} ({} 字节)", name, byte_count);
            } else if (name.ends_with(".md") || name.ends_with(".markdown"))
                && !name.contains("content_list")
            {
                let mut content = String::new();
                file.read_to_string(&mut content)
                    .map_err(|e| format!("读取 Markdown 文件 {} 失败: {}", name, e))?;
                if content.len() > markdown.len() {
                    markdown = content;
                }
                log::info!("找到 Markdown 文件: {} ({} 字符)", name, markdown.len());
                // Debug: print first 200 chars to verify content start
                let preview: String = markdown.chars().take(200).collect();
                log::info!("Markdown 开头 200 字符: {}", preview);
            }
        }

        // Parse structured data: prefer layout.json (has page_size + bbox in same space)
        let items = if let Some(ref raw) = layout_raw {
            match parse_layout_json(&raw) {
                Ok(parsed) => {
                    log::info!("成功解析 layout.json: {} 个结构化段落", parsed.len());
                    parsed
                }
                Err(e) => {
                    log::warn!("layout.json 解析失败: {}", e);
                    vec![]
                }
            }
        } else if let Some(raw) = content_list_raw {
            match parse_content_list(&raw) {
                Ok(parsed) => {
                    log::info!("成功解析 content_list.json: {} 个结构化段落", parsed.len());
                    parsed
                }
                Err(e) => {
                    log::warn!("content_list.json 解析失败（将仅使用 Markdown）: {}", e);
                    vec![]
                }
            }
        } else {
            log::warn!("zip 中未找到结构化数据，将仅使用 Markdown");
            vec![]
        };

        if markdown.is_empty() && items.is_empty() {
            return Err("zip 中未找到任何可提取的内容".into());
        }

        log::info!(
            "提取完成: Markdown {} 字符, {} 个结构化段落, {} 张图片",
            markdown.len(),
            items.len(),
            images.len()
        );

        Ok(ExtractionResult {
            markdown,
            items,
            images,
            layout_raw,
        })
    }

    /// Full extraction flow: submit + upload → poll → download zip → parse.
    /// If `zip_save_path` is provided, the raw ZIP is saved locally before extraction.
    /// Emits `extraction-progress` events via the Tauri `app` handle.
    pub async fn extract_pdf(
        &self,
        pdf_path: &std::path::Path,
        zip_save_path: Option<&std::path::Path>,
        app: &tauri::AppHandle,
    ) -> Result<ExtractionResult, String> {
        let start = Instant::now();

        let _ = app.emit(
            "extraction-progress",
            ExtractionProgress {
                stage: "submitting".into(),
                percent: 0,
                message: "正在提交 PDF...".into(),
                elapsed_secs: 0,
            },
        );

        let batch_id = self.submit_and_upload(pdf_path, app, start).await?;
        let zip_url = self.poll_batch(&batch_id, app, start).await?;

        let _ = app.emit(
            "extraction-progress",
            ExtractionProgress {
                stage: "downloading".into(),
                percent: 90,
                message: "正在下载并解析结果...".into(),
                elapsed_secs: start.elapsed().as_secs(),
            },
        );

        let result = self.download_and_parse(&zip_url, zip_save_path).await?;

        let _ = app.emit(
            "extraction-progress",
            ExtractionProgress {
                stage: "done".into(),
                percent: 100,
                message: "提取完成".into(),
                elapsed_secs: start.elapsed().as_secs(),
            },
        );

        Ok(result)
    }
}
