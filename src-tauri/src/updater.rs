use crate::schema::truncate_chars;
use chrono::Utc;
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

pub const REPO_RELEASES_URL: &str = "https://github.com/CenkerSipahi/WillDo/releases";
pub const ALLOWED_REPO_PREFIX: &str = "https://github.com/CenkerSipahi/WillDo";
pub const LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/CenkerSipahi/WillDo/releases/latest";

const REQUEST_TIMEOUT_SECS: u64 = 5;
const MAX_RELEASE_NOTES_CHARS: usize = 2000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResponse {
    pub update_available: bool,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub release_url: String,
    pub release_notes: Option<String>,
    pub checked_at: String,
    pub error: Option<String>,
}

fn parse_semver_core(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    let core = stripped
        .split(['-', '+'])
        .next()
        .unwrap_or("");
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

/// Returns `true` when `latest` has a strictly higher core `MAJOR.MINOR.PATCH` than `current`.
/// Strips a leading `v`/`V` and ignores pre-release/build suffixes when comparing core numbers.
pub fn compare_semver(current: &str, latest: &str) -> bool {
    let (Some(cur), Some(lat)) = (parse_semver_core(current), parse_semver_core(latest)) else {
        return false;
    };
    lat > cur
}

/// Strictly validates GitHub repository/release URLs before delegating to the OS browser.
pub fn is_allowed_release_url(url: &str) -> bool {
    if url.is_empty() {
        return false;
    }
    if url.chars().any(|c| {
        !c.is_ascii()
            || c.is_control()
            || c.is_whitespace()
            || matches!(c, '\\' | '@' | '?' | '#' | '%')
    }) {
        return false;
    }
    if url == ALLOWED_REPO_PREFIX {
        return true;
    }
    let Some(rest) = url.strip_prefix("https://github.com/CenkerSipahi/WillDo/") else {
        return false;
    };
    !rest.split('/').any(|seg| seg == "." || seg == "..")
}

/// Performs a privacy-first blocking GET against GitHub's latest release endpoint.
/// Never panics and never exposes raw transport errors or stack traces.
pub fn check_for_updates_blocking(current_version: &str) -> UpdateCheckResponse {
    let checked_at = Utc::now().to_rfc3339();
    let user_agent = format!("WillDo/{current_version}");

    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .redirects(0)
        .build();

    let result = agent
        .get(LATEST_RELEASE_API)
        .set("User-Agent", &user_agent)
        .set("Accept", "application/vnd.github+json")
        .call();

    match result {
        Ok(response) => {
            let body: Value = match response.into_json() {
                Ok(v) => v,
                Err(_) => {
                    return UpdateCheckResponse {
                        update_available: false,
                        current_version: current_version.to_string(),
                        latest_version: None,
                        release_url: REPO_RELEASES_URL.to_string(),
                        release_notes: None,
                        checked_at,
                        error: Some("Sürüm bilgisi okunamadı.".to_string()),
                    };
                }
            };

            let tag = body
                .get("tag_name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());

            let Some(latest_tag) = tag else {
                return UpdateCheckResponse {
                    update_available: false,
                    current_version: current_version.to_string(),
                    latest_version: None,
                    release_url: REPO_RELEASES_URL.to_string(),
                    release_notes: None,
                    checked_at,
                    error: Some("Sürüm etiketi bulunamadı.".to_string()),
                };
            };

            let release_url = body
                .get("html_url")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|u| is_allowed_release_url(u))
                .unwrap_or(REPO_RELEASES_URL)
                .to_string();

            let release_notes = body
                .get("body")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| truncate_chars(s, MAX_RELEASE_NOTES_CHARS));

            let update_available = compare_semver(current_version, latest_tag);

            UpdateCheckResponse {
                update_available,
                current_version: current_version.to_string(),
                latest_version: Some(latest_tag.to_string()),
                release_url,
                release_notes,
                checked_at,
                error: None,
            }
        }
        Err(ureq::Error::Status(404, _)) => UpdateCheckResponse {
            update_available: false,
            current_version: current_version.to_string(),
            latest_version: None,
            release_url: REPO_RELEASES_URL.to_string(),
            release_notes: None,
            checked_at,
            error: None,
        },
        Err(ureq::Error::Status(403 | 429, _)) => UpdateCheckResponse {
            update_available: false,
            current_version: current_version.to_string(),
            latest_version: None,
            release_url: REPO_RELEASES_URL.to_string(),
            release_notes: None,
            checked_at,
            error: Some("GitHub istek sınırına ulaşıldı. Daha sonra tekrar deneyin.".to_string()),
        },
        Err(ureq::Error::Status(code, _)) => UpdateCheckResponse {
            update_available: false,
            current_version: current_version.to_string(),
            latest_version: None,
            release_url: REPO_RELEASES_URL.to_string(),
            release_notes: None,
            checked_at,
            error: Some(format!("Güncelleme sunucusu yanıt vermedi (HTTP {code}).")),
        },
        Err(ureq::Error::Transport(_)) => UpdateCheckResponse {
            update_available: false,
            current_version: current_version.to_string(),
            latest_version: None,
            release_url: REPO_RELEASES_URL.to_string(),
            release_notes: None,
            checked_at,
            error: Some("Güncelleme kontrolü yapılamadı. İnternet bağlantınızı kontrol edin.".to_string()),
        },
    }
}
