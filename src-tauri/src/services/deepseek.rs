use super::ai_provider::AiRuntimeConfig;
use futures_util::{Stream, StreamExt};
use serde::{Deserialize, Serialize};
use std::pin::Pin;
use std::time::Duration;

#[derive(Debug, Serialize)]
struct ChatRequest {
    model: String,
    messages: Vec<Message>,
    stream: bool,
    temperature: f64,
    max_tokens: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    thinking: Option<ThinkingConfig>,
    #[serde(skip_serializing_if = "Option::is_none")]
    enable_thinking: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    response_format: Option<ResponseFormat>,
}

#[derive(Debug, Serialize)]
struct ResponseFormat {
    #[serde(rename = "type")]
    format_type: String,
}

#[derive(Debug, Serialize)]
struct ThinkingConfig {
    #[serde(rename = "type")]
    thinking_type: String,
}

#[derive(Debug, Serialize)]
struct Message {
    role: String,
    content: String,
}

#[derive(Debug, Deserialize)]
struct StreamChunk {
    choices: Vec<Choice>,
}

#[derive(Debug, Deserialize)]
struct Choice {
    delta: Delta,
    index: Option<u32>,
}

#[derive(Debug, Deserialize)]
struct Delta {
    content: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ChatResponse {
    choices: Vec<ChatResponseChoice>,
}

#[derive(Debug, Deserialize)]
struct ChatResponseChoice {
    message: ChatResponseMessage,
}

#[derive(Debug, Deserialize)]
struct ChatResponseMessage {
    content: Option<String>,
}

#[derive(Debug, Deserialize)]
struct StructuredTranslation {
    translation: String,
}

const MATH_PLACEHOLDER_PREFIX: &str = "[[PA-MATH-";

type ByteStream = Pin<Box<dyn Stream<Item = Result<Vec<u8>, String>> + Send>>;
type TextStream = Pin<Box<dyn Stream<Item = Result<String, String>> + Send>>;

#[derive(Debug, Clone, Default)]
pub struct TranslationContext {
    pub paper_title: Option<String>,
    pub research_field: Option<String>,
    pub section_path: Option<String>,
}

fn build_translation_input(protected_text: &str, context: Option<&TranslationContext>) -> String {
    let Some(context) = context else {
        return protected_text.to_string();
    };
    let mut background = Vec::new();
    if let Some(title) = context
        .paper_title
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    {
        background.push(format!("论文标题：{}", title.trim()));
    }
    if let Some(field) = context
        .research_field
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    {
        background.push(format!("论文领域：{}", field.trim()));
    }
    if let Some(section) = context
        .section_path
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    {
        background.push(format!("当前章节：{}", section.trim()));
    }
    if background.is_empty() {
        return protected_text.to_string();
    }
    format!(
        "以下背景仅用于理解语境，不得翻译或输出：\n{}\n\n待翻译文本：\n{}",
        background.join("\n"),
        protected_text
    )
}

#[derive(Debug, Default)]
struct ProtectedMath {
    text: String,
    replacements: Vec<(String, String)>,
}

impl ProtectedMath {
    fn protect(text: &str) -> Self {
        let mut protected = Self::default();
        let mut cursor = 0;

        while cursor < text.len() {
            let Some((start, open, close, allow_newline)) = find_next_math_start(text, cursor)
            else {
                protected.text.push_str(&text[cursor..]);
                break;
            };

            protected.text.push_str(&text[cursor..start]);
            let content_start = start + open.len();
            let Some(close_offset) = find_math_end(&text[content_start..], close, allow_newline)
            else {
                protected.text.push_str(&text[start..content_start]);
                cursor = content_start;
                continue;
            };
            let end = content_start + close_offset + close.len();
            let formula = &text[start..end];

            // Do not treat an empty pair or a dollar amount such as "$10" as math.
            let inner = &text[content_start..content_start + close_offset];
            if inner.trim().is_empty()
                || (open == "$"
                    && inner
                        .chars()
                        .all(|ch| ch.is_ascii_digit() || ".,".contains(ch)))
            {
                protected.text.push_str(open);
                cursor = content_start;
                continue;
            }

            let token = format!(
                "{}{}]]",
                MATH_PLACEHOLDER_PREFIX,
                protected.replacements.len()
            );
            protected.text.push_str(&token);
            protected.replacements.push((token, formula.to_string()));
            cursor = end;
        }

        protected
    }
}

fn build_structured_translation_input(
    protected: &ProtectedMath,
    context: Option<&TranslationContext>,
    retry_reason: Option<&str>,
) -> String {
    let formula_catalog = protected
        .replacements
        .iter()
        .enumerate()
        .filter_map(|(id, (token, latex))| {
            let position = protected.text.find(token)?;
            let left_context = protected.text[..position]
                .chars()
                .rev()
                .take(60)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<String>();
            let right_context = protected.text[position + token.len()..]
                .chars()
                .take(60)
                .collect::<String>();
            Some(serde_json::json!({
                "id": id,
                "marker": token,
                "latex": latex,
                "left_context": left_context,
                "right_context": right_context,
            }))
        })
        .collect::<Vec<_>>();

    serde_json::json!({
        "context": {
            "paper_title": context.and_then(|value| value.paper_title.as_deref()),
            "research_field": context.and_then(|value| value.research_field.as_deref()),
            "section_path": context.and_then(|value| value.section_path.as_deref()),
        },
        "protected_text": protected.text,
        "formula_catalog": formula_catalog,
        "retry_reason": retry_reason,
    })
    .to_string()
}

fn restore_structured_translation(
    translation: StructuredTranslation,
    replacements: &[(String, String)],
) -> Result<String, String> {
    let translated = translation.translation;
    if translated.trim().is_empty() {
        return Err("结构化译文为空".to_string());
    }

    if replacements
        .iter()
        .any(|(_, formula)| !formula.is_empty() && translated.contains(formula))
    {
        return Err("译文直接包含了公式内容，应保留对应公式标记".to_string());
    }

    let mut occurrences = Vec::with_capacity(replacements.len());
    for (id, (token, _)) in replacements.iter().enumerate() {
        let positions = translated
            .match_indices(token)
            .map(|(position, _)| position)
            .collect::<Vec<_>>();
        match positions.as_slice() {
            [] => return Err(format!("缺少公式编号 {}", id)),
            [position] => occurrences.push((*position, id)),
            _ => return Err(format!("公式编号 {} 重复", id)),
        }
    }

    occurrences.sort_by_key(|(position, _)| *position);
    let mut output = String::with_capacity(translated.len());
    let mut cursor = 0;
    for (position, id) in occurrences {
        output.push_str(&translated[cursor..position]);
        let (token, formula) = &replacements[id];
        output.push_str(formula);
        cursor = position + token.len();
    }
    output.push_str(&translated[cursor..]);
    if output.contains(MATH_PLACEHOLDER_PREFIX) {
        return Err("译文包含未知或被改写的公式标记".to_string());
    }
    Ok(output)
}

fn is_escaped(text: &str, byte_index: usize) -> bool {
    let preceding_backslashes = text[..byte_index]
        .bytes()
        .rev()
        .take_while(|byte| *byte == b'\\')
        .count();
    preceding_backslashes % 2 == 1
}

fn find_next_math_start(
    text: &str,
    from: usize,
) -> Option<(usize, &'static str, &'static str, bool)> {
    let candidates = [
        ("$$", "$$", true),
        ("\\[", "\\]", true),
        ("\\(", "\\)", false),
        ("$", "$", false),
    ];

    candidates
        .iter()
        .filter_map(|(open, close, allow_newline)| {
            let mut search_from = from;
            while let Some(offset) = text[search_from..].find(open) {
                let start = search_from + offset;
                if !is_escaped(text, start) {
                    // Let the $$ candidate handle a double-dollar delimiter.
                    if *open != "$" || !text[start..].starts_with("$$") {
                        return Some((start, *open, *close, *allow_newline));
                    }
                }
                search_from = start + open.len();
            }
            None
        })
        .min_by_key(|candidate| candidate.0)
}

fn find_math_end(text: &str, delimiter: &str, allow_newline: bool) -> Option<usize> {
    let mut search_from = 0;
    while let Some(offset) = text[search_from..].find(delimiter) {
        let found = search_from + offset;
        if !allow_newline && text[..found].contains('\n') {
            return None;
        }
        if !is_escaped(text, found) {
            return Some(found);
        }
        search_from = found + delimiter.len();
    }
    None
}

/// Verify the configured key and model with the smallest practical request.
pub async fn test_connection(provider: &AiRuntimeConfig) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| "无法初始化网络连接".to_string())?;
    let request_body = ChatRequest {
        model: provider.model.clone(),
        messages: vec![Message {
            role: "user".to_string(),
            content: "Reply OK".to_string(),
        }],
        stream: false,
        temperature: 0.0,
        max_tokens: 4,
        thinking: None,
        enable_thinking: None,
        response_format: None,
    };

    let response = client
        .post(&provider.api_url)
        .bearer_auth(&provider.api_key)
        .json(&request_body)
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() {
                "连接超时，请检查网络后重试".to_string()
            } else if error.is_connect() {
                format!(
                    "无法连接{}，请检查网络、代理或接口地址",
                    provider.display_name
                )
            } else {
                format!("连接失败：{}", error)
            }
        })?;

    let status = response.status().as_u16();
    let body = response.text().await.unwrap_or_default();
    let api_message = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|value| {
            value
                .pointer("/error/message")?
                .as_str()
                .map(str::to_string)
        })
        .unwrap_or_default();

    match status {
        200..=299 => Ok("连接正常，API Key 与当前模型均可用".to_string()),
        401 | 403 => Err("API Key 无效或没有访问权限".to_string()),
        400 | 404
            if api_message.to_lowercase().contains("model") || api_message.contains("模型") =>
        {
            Err(format!(
                "当前模型 {} 不可用，请检查模型设置",
                provider.model
            ))
        }
        404 => {
            Err("接口地址返回 404，请检查 Base URL；程序支持自动补全 /chat/completions".to_string())
        }
        402 => Err("账户余额不足，请充值后重试".to_string()),
        429 => Err("请求受限：请检查账户额度或稍后重试".to_string()),
        500..=599 => Err(format!(
            "{}服务暂时不可用，请稍后重试",
            provider.display_name
        )),
        _ if !api_message.is_empty() => Err(format!(
            "{}返回异常：{}",
            provider.display_name, api_message
        )),
        status => Err(format!(
            "{}返回异常（HTTP {}）",
            provider.display_name, status
        )),
    }
}

/// Stream translation from the configured OpenAI-compatible API.
/// Yields content chunks as they arrive via SSE.
pub async fn translate_stream(
    provider: &AiRuntimeConfig,
    text: &str,
    context: Option<&TranslationContext>,
) -> Result<Pin<Box<dyn futures_util::Stream<Item = Result<String, String>> + Send>>, String> {
    let protected = ProtectedMath::protect(text);

    // Formula-free text keeps the low-latency streaming path. Formula-bearing
    // text uses a structured response so the model never has to reproduce LaTeX.
    if protected.replacements.is_empty() {
        let translation_input = build_translation_input(&protected.text, context);
        return request_translation_stream(provider, &translation_input, false).await;
    }

    let mut last_validation_error = String::new();
    for attempt in 0..2 {
        let result = request_structured_translation(
            provider,
            &protected,
            attempt == 0,
            context,
            (attempt > 0).then_some(last_validation_error.as_str()),
        )
        .await;
        let restored = match result {
            Ok(result) => restore_structured_translation(result, &protected.replacements),
            Err(error)
                if error.starts_with("AUTH_FAILED") || error.contains("API 调用频率过高") =>
            {
                return Err(error);
            }
            Err(error) => Err(error),
        };
        match restored {
            Ok(complete) => {
                return Ok(Box::pin(futures_util::stream::once(
                    async move { Ok(complete) },
                )));
            }
            Err(error) => last_validation_error = error,
        }
    }

    Err(format!(
        "公式结构校验失败（{}）；已自动重试 1 次，仍未能安全恢复公式",
        last_validation_error
    ))
}

async fn request_structured_translation(
    provider: &AiRuntimeConfig,
    protected: &ProtectedMath,
    allow_thinking: bool,
    context: Option<&TranslationContext>,
    retry_reason: Option<&str>,
) -> Result<StructuredTranslation, String> {
    let client = reqwest::Client::new();
    let use_thinking = provider.thinking_enabled && allow_thinking;
    let thinking_config =
        (use_thinking && provider.thinking_adapter == "thinking_object").then(|| ThinkingConfig {
            thinking_type: "enabled".to_string(),
        });
    let request_body = ChatRequest {
        model: provider.model.clone(),
        thinking: thinking_config,
        enable_thinking: (provider.thinking_adapter == "enable_thinking").then_some(use_thinking),
        messages: vec![
            Message {
                role: "system".to_string(),
                content: "你是一位严谨的中英文学术翻译专家。请翻译输入 JSON 的 protected_text，context 只用于理解语境。[[PA-MATH-n]] 是不可拆分的公式语义标记，formula_catalog 给出了每个标记的原公式及其英文左右语境。标记必须始终跟随它在原句中代表的语义角色；中文语序改变时，应把正确标记和对应概念一起移动，绝不能只按编号顺序机械填入。例如英文“encode each task [[PA-MATH-0]] using encoder [[PA-MATH-1]]”应译为“使用编码器 [[PA-MATH-1]] 对每个任务 [[PA-MATH-0]] 编码”，不能译成“使用 [[PA-MATH-0]] 编码每个任务 [[PA-MATH-1]]”。每个标记必须逐字原样且恰好出现一次，不得改号、增删或直接输出 LaTeX。只返回 JSON 对象 {\"translation\":\"完整中文译文\"}，不要输出解释、Markdown、context 或 formula_catalog。".to_string(),
            },
            Message {
                role: "user".to_string(),
                content: build_structured_translation_input(protected, context, retry_reason),
            },
        ],
        stream: false,
        temperature: 0.0,
        max_tokens: 4096,
        response_format: Some(ResponseFormat {
            format_type: "json_object".to_string(),
        }),
    };

    let response = client
        .post(&provider.api_url)
        .bearer_auth(&provider.api_key)
        .json(&request_body)
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() {
                "请求超时，请检查网络连接".to_string()
            } else if error.is_connect() {
                format!("无法连接到{}，请检查网络或接口地址", provider.display_name)
            } else {
                format!("请求失败: {}", error)
            }
        })?;

    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|_| format!("无法读取{}结构化响应", provider.display_name))?;
    if status.as_u16() == 401 {
        return Err(format!(
            "AUTH_FAILED: {} API Key 无效",
            provider.display_name
        ));
    }
    if status.as_u16() == 429 {
        return Err("API 调用频率过高，请稍后重试".to_string());
    }
    if !status.is_success() {
        let detail = serde_json::from_str::<serde_json::Value>(&body)
            .ok()
            .and_then(|value| {
                value
                    .pointer("/error/message")?
                    .as_str()
                    .map(str::to_string)
            })
            .unwrap_or_else(|| format!("HTTP {}", status));
        return Err(format!(
            "{}结构化翻译失败：{}",
            provider.display_name, detail
        ));
    }

    let response = serde_json::from_str::<ChatResponse>(&body)
        .map_err(|_| format!("{}结构化响应格式不完整", provider.display_name))?;
    let content = response
        .choices
        .into_iter()
        .find_map(|choice| choice.message.content)
        .ok_or_else(|| format!("{}未返回结构化译文", provider.display_name))?;
    serde_json::from_str::<StructuredTranslation>(&content)
        .map_err(|error| format!("无法解析结构化译文：{}", error))
}

async fn request_translation_stream(
    provider: &AiRuntimeConfig,
    protected_text: &str,
    strict_retry: bool,
) -> Result<TextStream, String> {
    let client = reqwest::Client::new();

    let thinking_config =
        if provider.thinking_enabled && provider.thinking_adapter == "thinking_object" {
            Some(ThinkingConfig {
                thinking_type: "enabled".to_string(),
            })
        } else {
            None
        };

    let retry_instruction = if strict_retry {
        " 这是一次格式校验后的自动重试。输出前逐一核对所有公式标记，确保编号、数量、顺序和字符完全不变。"
    } else {
        ""
    };
    let request_body = ChatRequest {
        model: provider.model.clone(),
        thinking: thinking_config,
        enable_thinking: (provider.thinking_adapter == "enable_thinking").then_some(provider.thinking_enabled),
        messages: vec![
            Message {
                role: "system".to_string(),
                content: format!("你是一位严谨的中英文学术翻译专家。请将待翻译文本准确、自然地翻译成中文，忠实保留原文的论证关系、限定条件、否定、比较和因果关系，不得遗漏、扩写或添加解释。专业术语保持一致；作者名、模型名、数据集名、缩写、引文编号和数值原则上保持原样。只返回译文，不添加标题、注释、引号或翻译说明。如果待翻译文本已经是中文，直接返回原文。文本中形如 [[PA-MATH-0]] 的标记代表数学公式：必须逐字原样保留，不得翻译、改写、增删、添加空格、添加 Markdown 格式或改成 HTML。{}", retry_instruction),
            },
            Message {
                role: "user".to_string(),
                content: protected_text.to_string(),
            },
        ],
        stream: true,
        temperature: 0.0,
        max_tokens: 4096,
        response_format: None,
    };

    let response = client
        .post(&provider.api_url)
        .header("Authorization", format!("Bearer {}", provider.api_key))
        .header("Content-Type", "application/json")
        .json(&request_body)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "请求超时，请检查网络连接".to_string()
            } else if e.is_connect() {
                format!("无法连接到{}，请检查网络或接口地址", provider.display_name)
            } else {
                format!("请求失败: {}", e)
            }
        })?;

    if response.status() == 401 {
        return Err(format!(
            "AUTH_FAILED: {} API Key 无效",
            provider.display_name
        ));
    }
    if response.status() == 429 {
        return Err("API 调用频率过高，请稍后重试".into());
    }
    if !response.status().is_success() {
        return Err(format!("API 返回错误: HTTP {}", response.status()));
    }

    let raw: ByteStream = Box::pin(response.bytes_stream().map(|chunk_result| {
        chunk_result
            .map(|bytes| bytes.to_vec())
            .map_err(|error| format!("流读取错误: {}", error))
    }));
    Ok(decode_sse_stream(raw))
}

fn decode_sse_stream(raw: ByteStream) -> TextStream {
    Box::pin(futures_util::stream::unfold(
        (raw, Vec::<u8>::new(), false),
        |(mut raw, mut buffer, mut eof)| async move {
            loop {
                if let Some(event) = take_complete_sse_event(&mut buffer) {
                    match parse_sse_event(&event) {
                        Ok(Some(content)) if !content.is_empty() => {
                            return Some((Ok(content), (raw, buffer, eof)));
                        }
                        Ok(_) => continue,
                        Err(error) => return Some((Err(error), (raw, Vec::new(), true))),
                    }
                }

                if eof {
                    if buffer.iter().all(|byte| byte.is_ascii_whitespace()) {
                        return None;
                    }
                    let event = std::mem::take(&mut buffer);
                    match parse_sse_event(&event) {
                        Ok(Some(content)) if !content.is_empty() => {
                            return Some((Ok(content), (raw, buffer, true)));
                        }
                        Ok(_) => return None,
                        Err(error) => return Some((Err(error), (raw, buffer, true))),
                    }
                }

                match raw.next().await {
                    Some(Ok(bytes)) => buffer.extend_from_slice(&bytes),
                    Some(Err(error)) => {
                        return Some((Err(error), (raw, Vec::new(), true)));
                    }
                    None => eof = true,
                }
            }
        },
    ))
}

fn take_complete_sse_event(buffer: &mut Vec<u8>) -> Option<Vec<u8>> {
    let mut index = 0;
    while index < buffer.len() {
        let delimiter_len = if buffer[index..].starts_with(b"\r\n\r\n") {
            4
        } else if buffer[index..].starts_with(b"\n\n") {
            2
        } else {
            index += 1;
            continue;
        };
        let event = buffer[..index].to_vec();
        buffer.drain(..index + delimiter_len);
        return Some(event);
    }
    None
}

fn parse_sse_event(event: &[u8]) -> Result<Option<String>, String> {
    let text = std::str::from_utf8(event)
        .map_err(|_| "AI 响应包含无效 UTF-8 数据，请重试翻译".to_string())?;
    let data = text
        .lines()
        .filter_map(|line| line.strip_prefix("data:"))
        .map(|line| line.strip_prefix(' ').unwrap_or(line))
        .collect::<Vec<_>>()
        .join("\n");

    if data.is_empty() || data.trim() == "[DONE]" {
        return Ok(None);
    }

    let chunk = serde_json::from_str::<StreamChunk>(&data)
        .map_err(|_| "AI 流式响应格式不完整，请重试翻译".to_string())?;
    let content = chunk
        .choices
        .into_iter()
        .filter_map(|choice| choice.delta.content)
        .collect::<String>();
    Ok((!content.is_empty()).then_some(content))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds_only_non_empty_translation_context() {
        let context = TranslationContext {
            paper_title: Some("Attention Is All You Need".to_string()),
            research_field: Some("  自然语言处理  ".to_string()),
            section_path: None,
        };
        let input = build_translation_input("Translate this.", Some(&context));
        assert!(input.contains("论文标题：Attention Is All You Need"));
        assert!(input.contains("论文领域：自然语言处理"));
        assert!(!input.contains("当前章节："));
        assert!(input.ends_with("待翻译文本：\nTranslate this."));
    }

    #[test]
    fn parses_one_complete_sse_event() {
        let event = br#"data: {"id":"1","choices":[{"delta":{"content":"machine"},"index":0}]}"#;
        assert_eq!(parse_sse_event(event).unwrap(), Some("machine".to_string()));
        assert_eq!(parse_sse_event(b"data: [DONE]").unwrap(), None);
        assert_eq!(parse_sse_event(b"").unwrap(), None);
    }

    #[tokio::test]
    async fn buffers_sse_at_every_possible_network_split() {
        let sse = concat!(
            "data: {\"id\":\"1\",\"choices\":[{\"delta\":{\"content\":\"机器[[PA-\"},\"index\":0}]}\r\n\r\n",
            "data: {\"id\":\"2\",\"choices\":[{\"delta\":{\"content\":\"MATH-0]]学习\"},\"index\":0}]}\r\n\r\n",
            "data: [DONE]\r\n\r\n"
        )
        .as_bytes();

        for split in 1..sse.len() {
            let chunks = vec![
                Ok::<Vec<u8>, String>(sse[..split].to_vec()),
                Ok::<Vec<u8>, String>(sse[split..].to_vec()),
            ];
            let raw: ByteStream = Box::pin(futures_util::stream::iter(chunks));
            let mut decoded = decode_sse_stream(raw);
            let mut output = String::new();
            while let Some(item) = decoded.next().await {
                output.push_str(&item.unwrap());
            }
            assert_eq!(output, "机器[[PA-MATH-0]]学习", "split at byte {split}");
        }
    }

    #[tokio::test]
    async fn reports_malformed_complete_sse_event() {
        let raw: ByteStream = Box::pin(futures_util::stream::iter(vec![Ok::<Vec<u8>, String>(
            b"data: {broken json}\n\n".to_vec(),
        )]));
        let mut decoded = decode_sse_stream(raw);
        assert!(decoded.next().await.unwrap().is_err());
    }

    #[test]
    fn protects_supported_math_delimiters() {
        let protected = ProtectedMath::protect(
            "Let $x_{1}$ approach \\(y^2\\), then use $$z = 3$$ and \\[w = 4\\].",
        );

        assert_eq!(protected.replacements.len(), 4);
        assert_eq!(
            protected.text,
            "Let [[PA-MATH-0]] approach [[PA-MATH-1]], then use [[PA-MATH-2]] and [[PA-MATH-3]]."
        );
        assert_eq!(protected.replacements[0].1, "$x_{1}$");
        assert_eq!(protected.replacements[1].1, "\\(y^2\\)");
    }

    #[test]
    fn builds_inline_structured_input_with_formula_context() {
        let protected = ProtectedMath::protect("Given $x$ and $y$.");
        let input = build_structured_translation_input(&protected, None, None);
        let serialized = serde_json::from_str::<serde_json::Value>(&input).unwrap();
        assert_eq!(
            serialized["protected_text"],
            "Given [[PA-MATH-0]] and [[PA-MATH-1]]."
        );
        assert_eq!(serialized["formula_catalog"][0]["marker"], "[[PA-MATH-0]]");
        assert_eq!(serialized["formula_catalog"][0]["latex"], "$x$");
        assert!(serialized["formula_catalog"][0]["left_context"]
            .as_str()
            .unwrap()
            .ends_with("Given "));
        assert!(serialized["formula_catalog"][0]["right_context"]
            .as_str()
            .unwrap()
            .starts_with(" and "));
    }

    #[test]
    fn structured_restore_allows_formula_reordering() {
        let protected = ProtectedMath::protect("Query $x$ from task $T_i$.");
        let translation = StructuredTranslation {
            translation: "对于任务[[PA-MATH-1]]中的查询[[PA-MATH-0]]。".to_string(),
        };
        assert_eq!(
            restore_structured_translation(translation, &protected.replacements).unwrap(),
            "对于任务$T_i$中的查询$x$。"
        );
    }

    #[test]
    fn structured_restore_rejects_missing_duplicate_and_unknown_formula_ids() {
        let protected = ProtectedMath::protect("Map $x$ to $y$.");

        let missing = StructuredTranslation {
            translation: "映射[[PA-MATH-0]]。".to_string(),
        };
        assert!(
            restore_structured_translation(missing, &protected.replacements)
                .unwrap_err()
                .contains("缺少公式编号 1")
        );

        let duplicate = StructuredTranslation {
            translation: "[[PA-MATH-0]][[PA-MATH-0]][[PA-MATH-1]]".to_string(),
        };
        assert!(
            restore_structured_translation(duplicate, &protected.replacements)
                .unwrap_err()
                .contains("公式编号 0 重复")
        );

        let unknown = StructuredTranslation {
            translation: "[[PA-MATH-0]][[PA-MATH-1]][[PA-MATH-9]]".to_string(),
        };
        assert!(
            restore_structured_translation(unknown, &protected.replacements)
                .unwrap_err()
                .contains("未知或被改写")
        );

        let leaked_formula = StructuredTranslation {
            translation: "错误地复制了 $x$ [[PA-MATH-0]][[PA-MATH-1]]".to_string(),
        };
        assert!(
            restore_structured_translation(leaked_formula, &protected.replacements)
                .unwrap_err()
                .contains("直接包含了公式内容")
        );
    }

    #[test]
    fn leaves_unclosed_math_unchanged() {
        let protected = ProtectedMath::protect("An incomplete $x_{1} expression");
        assert_eq!(protected.text, "An incomplete $x_{1} expression");
        assert!(protected.replacements.is_empty());
    }
}
