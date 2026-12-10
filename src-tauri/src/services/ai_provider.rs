use crate::db::config;
use crate::services::crypto;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const PROVIDER_IDS: [&str; 6] = ["deepseek", "glm", "qwen", "kimi", "mimo", "custom"];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiProviderConfig {
    pub id: String,
    pub display_name: String,
    pub api_url: String,
    pub api_key: String,
    pub model: String,
    pub thinking_enabled: bool,
    pub thinking_adapter: String,
    pub supports_json_mode: bool,
    pub configured: bool,
    pub verified: bool,
    pub active: bool,
}

#[derive(Debug, Clone)]
pub struct AiRuntimeConfig {
    pub id: String,
    pub display_name: String,
    pub api_url: String,
    pub api_key: String,
    pub model: String,
    pub thinking_enabled: bool,
    pub thinking_adapter: String,
    pub supports_json_mode: bool,
}

pub fn display_name(id: &str) -> &'static str {
    match id {
        "deepseek" => "DeepSeek",
        "glm" => "智谱 GLM",
        "qwen" => "阿里云百炼",
        "kimi" => "Kimi",
        "mimo" => "MiMo",
        "custom" => "自定义接口",
        _ => "AI 服务",
    }
}

pub fn default_url(id: &str) -> &'static str {
    match id {
        "deepseek" => "https://api.deepseek.com/chat/completions",
        "glm" => "https://open.bigmodel.cn/api/paas/v4/chat/completions",
        "qwen" => "https://llm-fq4xh0ahh29zk8rb.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions",
        "kimi" => "https://api.moonshot.cn/v1/chat/completions",
        "mimo" => "https://api.xiaomimimo.com/v1/chat/completions",
        _ => "",
    }
}

/// Accept either an OpenAI-compatible base URL or the full chat-completions
/// endpoint. This also removes punctuation that is commonly copied together
/// with a URL from Chinese prose.
pub fn normalize_chat_completions_url(value: &str) -> String {
    let cleaned = value
        .trim()
        .trim_end_matches(|ch: char| matches!(ch, ',' | '，' | '。' | ';' | '；'))
        .trim_end_matches('/');
    if cleaned.is_empty() {
        return String::new();
    }
    if cleaned.ends_with("/chat/completions") {
        cleaned.to_string()
    } else {
        format!("{cleaned}/chat/completions")
    }
}

pub fn default_model(id: &str) -> &'static str {
    match id {
        "deepseek" => "deepseek-v4-flash",
        "glm" => "glm-4.5",
        "qwen" => "qwen3.8-max",
        "kimi" => "kimi-k3",
        "mimo" => "mimo-v2.5-pro",
        _ => "",
    }
}

pub fn thinking_adapter(id: &str) -> &'static str {
    match id {
        "deepseek" | "glm" => "thinking_object",
        "qwen" => "enable_thinking",
        _ => "none",
    }
}

fn key(id: &str, suffix: &str) -> String {
    format!("ai_provider_{}_{}", id, suffix)
}

pub fn is_secret_key(config_key: &str) -> bool {
    config_key == "mineru_api_key"
        || config_key == "deepseek_api_key"
        || (config_key.starts_with("ai_provider_") && config_key.ends_with("_api_key"))
}

pub fn encrypt_secret(value: &str) -> String {
    if value.is_empty() {
        String::new()
    } else {
        crypto::encrypt(value).unwrap_or_else(|_| value.to_string())
    }
}

pub fn decrypt_secret(value: &str) -> String {
    if value.is_empty() {
        String::new()
    } else {
        crypto::decrypt(value).unwrap_or_else(|_| value.to_string())
    }
}

fn signature(id: &str, api_url: &str, model: &str, api_key: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(id.as_bytes());
    hasher.update([0]);
    hasher.update(api_url.trim().as_bytes());
    hasher.update([0]);
    hasher.update(model.trim().as_bytes());
    hasher.update([0]);
    hasher.update(api_key.as_bytes());
    format!("{:x}", hasher.finalize())
}

fn connection_signature(id: &str, api_url: &str, api_key: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(id.as_bytes());
    hasher.update([0]);
    hasher.update(api_url.trim().as_bytes());
    hasher.update([0]);
    hasher.update(api_key.as_bytes());
    format!("{:x}", hasher.finalize())
}

fn is_verified_signature(saved: &str, runtime: &AiRuntimeConfig) -> bool {
    saved == connection_signature(&runtime.id, &runtime.api_url, &runtime.api_key)
        || saved
            == signature(
                &runtime.id,
                &runtime.api_url,
                &runtime.model,
                &runtime.api_key,
            )
}

pub fn ensure_migrated(conn: &Connection) -> Result<(), String> {
    if let Some(active_id) = config::get_config(conn, "ai_active_provider")? {
        if active_id == "longcat" {
            migrate_removed_longcat(conn)?;
        }
        return Ok(());
    }
    let old_key = config::get_config(conn, "deepseek_api_key")?.unwrap_or_default();
    let old_model = config::get_config(conn, "deepseek_model")?
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| default_model("deepseek").to_string());
    let old_thinking =
        config::get_config(conn, "deepseek_thinking")?.unwrap_or_else(|| "false".to_string());
    config::set_config(conn, "ai_active_provider", "deepseek")?;
    config::set_config(conn, &key("deepseek", "api_url"), default_url("deepseek"))?;
    config::set_config(conn, &key("deepseek", "model"), &old_model)?;
    config::set_config(conn, &key("deepseek", "thinking"), &old_thinking)?;
    if !old_key.is_empty() {
        config::set_config(conn, &key("deepseek", "api_key"), &old_key)?;
        let plain = decrypt_secret(&old_key);
        config::set_config(
            conn,
            &key("deepseek", "verified_signature"),
            &signature("deepseek", default_url("deepseek"), &old_model, &plain),
        )?;
    }
    Ok(())
}

/// LongCat was removed from the built-in provider list. Preserve an existing
/// LongCat setup as a custom OpenAI-compatible provider during upgrade.
fn migrate_removed_longcat(conn: &Connection) -> Result<(), String> {
    for suffix in ["api_url", "model", "thinking", "api_key"] {
        let old_key = key("longcat", suffix);
        if let Some(value) = config::get_config(conn, &old_key)? {
            config::set_config(conn, &key("custom", suffix), &value)?;
        }
    }

    let custom = read_plain(conn, "custom")?;
    if !custom.api_key.is_empty() && !custom.api_url.is_empty() && !custom.model.is_empty() {
        config::set_config(
            conn,
            &key("custom", "verified_signature"),
            &signature("custom", &custom.api_url, &custom.model, &custom.api_key),
        )?;
    }
    config::set_config(conn, "ai_active_provider", "custom")
}

fn validate_id(id: &str) -> Result<(), String> {
    if PROVIDER_IDS.contains(&id) {
        Ok(())
    } else {
        Err("不支持的 AI 供应商".to_string())
    }
}

fn read_plain(conn: &Connection, id: &str) -> Result<AiRuntimeConfig, String> {
    validate_id(id)?;
    let api_url = config::get_config(conn, &key(id, "api_url"))?
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| default_url(id).to_string());
    let api_url = normalize_chat_completions_url(&api_url);
    let model = config::get_config(conn, &key(id, "model"))?
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| default_model(id).to_string());
    let stored_key = config::get_config(conn, &key(id, "api_key"))?.unwrap_or_default();
    Ok(AiRuntimeConfig {
        id: id.to_string(),
        display_name: display_name(id).to_string(),
        api_url,
        api_key: decrypt_secret(&stored_key),
        model,
        thinking_enabled: config::get_config(conn, &key(id, "thinking"))?
            .map(|value| value == "true")
            .unwrap_or(false),
        thinking_adapter: thinking_adapter(id).to_string(),
        supports_json_mode: true,
    })
}

pub fn runtime_from_input(
    conn: &Connection,
    input: &AiProviderConfig,
) -> Result<AiRuntimeConfig, String> {
    validate_id(&input.id)?;
    let api_url = normalize_chat_completions_url(&input.api_url);
    if !api_url.is_empty() && !(api_url.starts_with("https://") || api_url.starts_with("http://")) {
        return Err("API 地址必须以 http:// 或 https:// 开头".to_string());
    }
    let current = read_plain(conn, &input.id)?;
    let api_key = if input.api_key.contains("****") {
        current.api_key
    } else {
        input.api_key.trim().to_string()
    };
    let model = input.model.trim().to_string();
    if api_key.is_empty() || api_url.is_empty() || model.is_empty() {
        return Err("请先完整填写 API Key、接口地址和模型".to_string());
    }
    Ok(AiRuntimeConfig {
        id: input.id.clone(),
        display_name: display_name(&input.id).to_string(),
        api_url,
        api_key,
        model,
        thinking_enabled: input.thinking_enabled,
        thinking_adapter: thinking_adapter(&input.id).to_string(),
        supports_json_mode: input.supports_json_mode,
    })
}

pub fn get_active(conn: &Connection) -> Result<AiRuntimeConfig, String> {
    ensure_migrated(conn)?;
    let id =
        config::get_config(conn, "ai_active_provider")?.unwrap_or_else(|| "deepseek".to_string());
    let runtime = read_plain(conn, &id)?;
    if runtime.api_key.trim().is_empty() {
        return Err(format!(
            "{} API Key 未配置，请在设置中填写",
            runtime.display_name
        ));
    }
    if runtime.api_url.trim().is_empty() || runtime.model.trim().is_empty() {
        return Err(format!("{} 的接口地址或模型未配置", runtime.display_name));
    }
    Ok(runtime)
}

pub fn list(conn: &Connection) -> Result<Vec<AiProviderConfig>, String> {
    ensure_migrated(conn)?;
    let active_id =
        config::get_config(conn, "ai_active_provider")?.unwrap_or_else(|| "deepseek".to_string());
    PROVIDER_IDS
        .iter()
        .map(|id| {
            let runtime = read_plain(conn, id)?;
            let verified = config::get_config(conn, &key(id, "verified_signature"))?
                .map(|saved| is_verified_signature(&saved, &runtime))
                .unwrap_or(false);
            let configured = !runtime.api_key.trim().is_empty()
                && !runtime.api_url.trim().is_empty()
                && !runtime.model.trim().is_empty();
            Ok(AiProviderConfig {
                id: id.to_string(),
                display_name: runtime.display_name,
                api_url: runtime.api_url,
                api_key: if runtime.api_key.is_empty() {
                    String::new()
                } else {
                    format!(
                        "{}****",
                        runtime.api_key.chars().take(4).collect::<String>()
                    )
                },
                model: runtime.model,
                thinking_enabled: runtime.thinking_enabled,
                thinking_adapter: runtime.thinking_adapter,
                supports_json_mode: runtime.supports_json_mode,
                configured,
                verified,
                active: *id == active_id,
            })
        })
        .collect()
}

pub fn save(conn: &Connection, input: &AiProviderConfig) -> Result<(), String> {
    validate_id(&input.id)?;
    let api_url = normalize_chat_completions_url(&input.api_url);
    if !api_url.is_empty() && !(api_url.starts_with("https://") || api_url.starts_with("http://")) {
        return Err("API 地址必须以 http:// 或 https:// 开头".to_string());
    }
    let current = read_plain(conn, &input.id)?;
    let plain_key = if input.api_key.contains("****") {
        current.api_key.clone()
    } else {
        input.api_key.trim().to_string()
    };
    let was_verified = config::get_config(conn, &key(&input.id, "verified_signature"))?
        .map(|saved| is_verified_signature(&saved, &current))
        .unwrap_or(false);
    let connection_unchanged = current.api_url == api_url && current.api_key == plain_key;
    config::set_config(conn, &key(&input.id, "api_url"), &api_url)?;
    config::set_config(conn, &key(&input.id, "model"), input.model.trim())?;
    config::set_config(
        conn,
        &key(&input.id, "thinking"),
        &input.thinking_enabled.to_string(),
    )?;
    config::set_config(
        conn,
        &key(&input.id, "api_key"),
        &encrypt_secret(&plain_key),
    )?;
    let verified_signature = if was_verified && connection_unchanged {
        connection_signature(&input.id, &api_url, &plain_key)
    } else {
        String::new()
    };
    config::set_config(
        conn,
        &key(&input.id, "verified_signature"),
        &verified_signature,
    )?;
    Ok(())
}

pub fn mark_verified(conn: &Connection, runtime: &AiRuntimeConfig) -> Result<(), String> {
    config::set_config(
        conn,
        &key(&runtime.id, "verified_signature"),
        &connection_signature(&runtime.id, &runtime.api_url, &runtime.api_key),
    )
}

pub fn get_by_id(conn: &Connection, id: &str) -> Result<AiRuntimeConfig, String> {
    ensure_migrated(conn)?;
    let runtime = read_plain(conn, id)?;
    if runtime.api_key.trim().is_empty()
        || runtime.api_url.trim().is_empty()
        || runtime.model.trim().is_empty()
    {
        return Err("请先完整填写 API Key、接口地址和模型".to_string());
    }
    Ok(runtime)
}

pub fn set_active(conn: &Connection, id: &str) -> Result<(), String> {
    let runtime = get_by_id(conn, id)?;
    let verified = config::get_config(conn, &key(id, "verified_signature"))?.unwrap_or_default();
    if !is_verified_signature(&verified, &runtime) {
        return Err("请先测试连接，验证 API Key 和接口地址后再启用".to_string());
    }
    config::set_config(conn, "ai_active_provider", id)
}

pub fn initialize_provider(conn: &Connection, id: &str, api_key: &str) -> Result<(), String> {
    validate_id(id)?;
    config::set_config(conn, "ai_active_provider", id)?;
    config::set_config(conn, &key(id, "api_url"), default_url(id))?;
    config::set_config(conn, &key(id, "model"), default_model(id))?;
    config::set_config(conn, &key(id, "thinking"), "false")?;
    config::set_config(conn, &key(id, "api_key"), &encrypt_secret(api_key))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_defaults_are_complete() {
        for id in ["deepseek", "glm", "qwen", "kimi", "mimo"] {
            assert!(default_url(id).ends_with("/chat/completions"));
            assert!(!default_model(id).is_empty());
        }
    }

    #[test]
    fn adapters_match_provider_protocols() {
        assert_eq!(thinking_adapter("glm"), "thinking_object");
        assert_eq!(thinking_adapter("qwen"), "enable_thinking");
        assert_eq!(thinking_adapter("kimi"), "none");
        assert_eq!(thinking_adapter("mimo"), "none");
        assert_eq!(thinking_adapter("custom"), "none");
    }

    #[test]
    fn normalizes_openai_compatible_base_urls() {
        assert_eq!(
            normalize_chat_completions_url("https://llm.example.com/compatible-mode/v1"),
            "https://llm.example.com/compatible-mode/v1/chat/completions"
        );
        assert_eq!(
            normalize_chat_completions_url(
                "https://llm.example.com/compatible-mode/v1/chat/completions/，"
            ),
            "https://llm.example.com/compatible-mode/v1/chat/completions"
        );
    }
}
