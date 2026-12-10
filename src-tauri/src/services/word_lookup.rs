use super::ai_provider::AiRuntimeConfig;
use serde::{Deserialize, Serialize};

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
    response_format: ResponseFormat,
}

#[derive(Debug, Serialize)]
struct ThinkingConfig {
    #[serde(rename = "type")]
    thinking_type: String,
}

#[derive(Debug, Serialize)]
struct ResponseFormat {
    #[serde(rename = "type")]
    format_type: String,
}

#[derive(Debug, Serialize)]
struct Message {
    role: String,
    content: String,
}

#[derive(Debug, Deserialize)]
struct ChatResponse {
    choices: Vec<ChatResponseChoice>,
}

#[derive(Debug, Deserialize)]
struct ChatResponseChoice {
    message: ChatResponseMessage,
    finish_reason: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ChatResponseMessage {
    content: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
struct WordLookupResult {
    phonetic: String,
    pos: String,
    meaning: String,
    example: String,
}

impl WordLookupResult {
    fn normalize(mut self) -> Result<Self, String> {
        self.phonetic = self.phonetic.trim().to_string();
        self.pos = self.pos.trim().to_string();
        self.meaning = self.meaning.trim().to_string();
        self.example = self.example.trim().to_string();
        if self.meaning.is_empty() {
            return Err("结构化查词结果缺少中文释义".to_string());
        }
        Ok(self)
    }
}

/// Look up a word and return one validated, canonical JSON object.
///
/// Word lookup used to parse each HTTP byte chunk as a complete SSE event.
/// Network chunks can split an SSE line at any byte, which randomly dropped
/// pieces of the JSON response. A lookup has no useful partial UI state, so a
/// non-streaming JSON response is both simpler and reliable here.
pub async fn lookup(
    provider: &AiRuntimeConfig,
    word: &str,
    context: &str,
) -> Result<String, String> {
    let mut last_error = String::new();

    for attempt in 0..2 {
        let result = request_lookup(provider, word, context, attempt == 0, attempt > 0).await;

        match result {
            Ok(result) => {
                return serde_json::to_string(&result)
                    .map_err(|error| format!("无法序列化查词结果：{}", error));
            }
            Err(error)
                if error.starts_with("AUTH_FAILED") || error.contains("API 调用频率过高") =>
            {
                return Err(error);
            }
            Err(error) => last_error = error,
        }
    }

    Err(format!("单词查询失败（{}）；已自动重试 1 次", last_error))
}

async fn request_lookup(
    provider: &AiRuntimeConfig,
    word: &str,
    context: &str,
    allow_thinking: bool,
    retrying: bool,
) -> Result<WordLookupResult, String> {
    let client = reqwest::Client::new();
    let input = serde_json::json!({
        "word": word,
        "context": context,
        "retrying_after_format_error": retrying,
    })
    .to_string();
    let request_body = ChatRequest {
        model: provider.model.clone(),
        messages: vec![
            Message {
                role: "system".to_string(),
                content: "你是一个严谨的英汉学术词典助手。根据输入 JSON 中的 word 和 context，返回且只返回一个 JSON 对象：{\"phonetic\":\"IPA 音标\",\"pos\":\"词性\",\"meaning\":\"符合当前语境的中文释义\",\"example\":\"包含该词的简洁英文例句\"}。四个字段必须都是字符串，不要返回解释、Markdown 或代码块。".to_string(),
            },
            Message {
                role: "user".to_string(),
                content: input,
            },
        ],
        stream: false,
        temperature: 0.0,
        max_tokens: 1024,
        thinking: (provider.thinking_enabled && allow_thinking && provider.thinking_adapter == "thinking_object").then(|| ThinkingConfig {
            thinking_type: "enabled".to_string(),
        }),
        enable_thinking: (provider.thinking_adapter == "enable_thinking")
            .then_some(provider.thinking_enabled && allow_thinking),
        response_format: ResponseFormat {
            format_type: "json_object".to_string(),
        },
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
                format!("请求失败：{}", error)
            }
        })?;

    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|_| format!("无法读取{}查词响应", provider.display_name))?;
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
        return Err(format!("{}查词失败：{}", provider.display_name, detail));
    }

    let response = serde_json::from_str::<ChatResponse>(&body)
        .map_err(|error| format!("{}查词响应格式不完整：{}", provider.display_name, error))?;
    let choice = response
        .choices
        .into_iter()
        .next()
        .ok_or_else(|| format!("{}未返回查词结果", provider.display_name))?;
    if choice.finish_reason.as_deref() == Some("length") {
        return Err("查词结果因输出长度限制被截断".to_string());
    }
    let content = choice
        .message
        .content
        .ok_or_else(|| format!("{}未返回查词内容", provider.display_name))?;

    parse_lookup_content(&content)
}

fn parse_lookup_content(content: &str) -> Result<WordLookupResult, String> {
    let trimmed = content.trim();
    let parsed = serde_json::from_str::<WordLookupResult>(trimmed)
        .or_else(|original_error| {
            let unfenced = trimmed
                .strip_prefix("```json")
                .or_else(|| trimmed.strip_prefix("```JSON"))
                .or_else(|| trimmed.strip_prefix("```"))
                .and_then(|value| value.strip_suffix("```"))
                .map(str::trim)
                .ok_or(original_error)?;
            serde_json::from_str::<WordLookupResult>(unfenced)
        })
        .map_err(|error| format!("无法解析结构化查词结果：{}", error))?;
    parsed.normalize()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_normalizes_lookup_json() {
        let result = parse_lookup_content(
            r#"{"phonetic":" /ˌvɪʒuəlaɪˈzeɪʃən/ ","pos":" n. ","meaning":" 可视化 ","example":" Visualization helps. "}"#,
        )
        .unwrap();
        assert_eq!(result.phonetic, "/ˌvɪʒuəlaɪˈzeɪʃən/");
        assert_eq!(result.pos, "n.");
        assert_eq!(result.meaning, "可视化");
        assert_eq!(result.example, "Visualization helps.");
    }

    #[test]
    fn accepts_a_markdown_fence_as_a_defensive_fallback() {
        let result = parse_lookup_content(
            "```json\n{\"phonetic\":\"/test/\",\"pos\":\"n.\",\"meaning\":\"测试\",\"example\":\"A test.\"}\n```",
        )
        .unwrap();
        assert_eq!(result.meaning, "测试");
    }

    #[test]
    fn rejects_missing_or_non_string_fields() {
        assert!(
            parse_lookup_content(r#"{"phonetic":"/test/","pos":"n.","meaning":"测试"}"#).is_err()
        );
        assert!(parse_lookup_content(
            r#"{"phonetic":"/test/","pos":"n.","meaning":["测试"],"example":"A test."}"#
        )
        .is_err());
    }
}
