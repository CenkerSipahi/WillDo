use crate::schema::truncate_chars;
use chrono::Utc;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

pub const REPO_RELEASES_URL: &str = "https://github.com/CenkerSipahi/WillDo/releases";
pub const ALLOWED_REPO_PREFIX: &str = "https://github.com/CenkerSipahi/WillDo";
pub const ALLOWED_ASSET_DOWNLOAD_PREFIX: &str =
    "https://github.com/CenkerSipahi/WillDo/releases/download/";
pub const LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/CenkerSipahi/WillDo/releases/latest";

const ALLOWED_REDIRECT_PREFIXES: &[&str] = &[
    "https://objects.githubusercontent.com/",
    "https://release-assets.githubusercontent.com/",
];
const REQUEST_TIMEOUT_SECS: u64 = 5;
const CHECKSUM_TIMEOUT_SECS: u64 = 15;
const DOWNLOAD_TIMEOUT_SECS: u64 = 120;
const MAX_RELEASE_NOTES_CHARS: usize = 2000;
const MAX_CHECKSUM_BYTES: usize = 64 * 1024;
const MAX_UPDATE_BYTES: u64 = 80 * 1024 * 1024;
const DOWNLOAD_CHUNK_BYTES: usize = 64 * 1024;
const MAX_ASSET_FILENAME_LEN: usize = 128;
const MAX_REDIRECTS: usize = 3;
const PROGRESS_MIN_INTERVAL: Duration = Duration::from_millis(150);
const PROGRESS_MIN_PERCENT_STEP: u64 = 2;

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
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size: Option<u64>,
    pub checksum_url: Option<String>,
    pub can_install_in_app: bool,
}

impl UpdateCheckResponse {
    fn empty(current_version: &str, checked_at: String, error: Option<String>) -> Self {
        Self {
            update_available: false,
            current_version: current_version.to_string(),
            latest_version: None,
            release_url: REPO_RELEASES_URL.to_string(),
            release_notes: None,
            checked_at,
            error,
            asset_name: None,
            asset_url: None,
            asset_size: None,
            checksum_url: None,
            can_install_in_app: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct DownloadedUpdate {
    pub file_name: String,
    pub file_path: PathBuf,
    #[allow(dead_code)]
    pub sha256: String,
    #[allow(dead_code)]
    pub bytes: u64,
}

fn parse_semver_core(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    let core = stripped.split(['-', '+']).next().unwrap_or("");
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

/// Strictly validates GitHub release asset download URLs (no query, fragment, userinfo, or traversal).
pub fn is_allowed_asset_url(url: &str) -> bool {
    if url.is_empty() || url.contains("..") {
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
    let Some(rest) = url.strip_prefix(ALLOWED_ASSET_DOWNLOAD_PREFIX) else {
        return false;
    };
    !rest.is_empty() && !rest.split('/').any(|seg| seg == ".")
}

/// Validates redirect hop URLs: either a direct GitHub release asset URL or a signed
/// GitHub CDN URL on `objects.githubusercontent.com` / `release-assets.githubusercontent.com`.
pub fn is_allowed_redirect_url(url: &str) -> bool {
    if is_allowed_asset_url(url) {
        return true;
    }
    if url.is_empty() {
        return false;
    }
    if url
        .chars()
        .any(|c| !c.is_ascii() || c.is_control() || c.is_whitespace() || c == '\\')
    {
        return false;
    }
    let Some(prefix) = ALLOWED_REDIRECT_PREFIXES.iter().find(|p| url.starts_with(**p)) else {
        return false;
    };
    let rest = &url[prefix.len()..];
    if rest.is_empty() {
        return false;
    }
    // Since `prefix` ends with `/`, authority is strictly the exact allowlisted host with no `@` or port.
    let path = rest.split(['?', '#']).next().unwrap_or("");
    if path.to_ascii_lowercase().contains("%2e") {
        return false;
    }
    !path.split('/').any(|seg| seg == "." || seg == "..")
}

/// Extracts `<tag>` strictly from `https://github.com/CenkerSipahi/WillDo/releases/download/<tag>/<filename>`
/// (requiring exactly two non-empty path segments after `download/`).
fn extract_release_tag(url: &str) -> Option<&str> {
    if !is_allowed_asset_url(url) {
        return None;
    }
    let rest = url.strip_prefix(ALLOWED_ASSET_DOWNLOAD_PREFIX)?;
    let mut parts = rest.split('/');
    let tag = parts.next()?;
    let filename = parts.next()?;
    if parts.next().is_some() || tag.is_empty() || filename.is_empty() {
        return None;
    }
    Some(tag)
}

/// Validates downloaded installer filename to block traversal, spaces, and unexpected extensions.
pub fn is_safe_asset_filename(name: &str) -> bool {
    if name.is_empty() || name.len() > MAX_ASSET_FILENAME_LEN || name.contains("..") {
        return false;
    }
    if !name
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return false;
    }
    if name.starts_with('.') {
        return false;
    }
    let has_valid_ext = name.ends_with(".apk") || name.ends_with(".exe");
    has_valid_ext && name.len() > 4
}

/// Selects the best platform installer asset and `SHA256SUMS.txt` checksum URL from release assets.
pub fn select_release_assets(
    assets: &[Value],
    target_platform: &str,
) -> (Option<(String, String, Option<u64>)>, Option<String>) {
    let (preferred_suffix, fallback_suffix) = match target_platform {
        "android" => (Some("_android-universal.apk"), Some(".apk")),
        "windows" => (Some("_x64-setup.exe"), Some(".exe")),
        _ => (None, None),
    };

    let mut preferred_match: Option<(String, String, Option<u64>)> = None;
    let mut fallback_match: Option<(String, String, Option<u64>)> = None;
    let mut checksum_url: Option<String> = None;

    for asset in assets {
        let Some(name) = asset.get("name").and_then(Value::as_str).map(str::trim) else {
            continue;
        };
        let Some(url) = asset
            .get("browser_download_url")
            .and_then(Value::as_str)
            .map(str::trim)
        else {
            continue;
        };

        if name == "SHA256SUMS.txt" {
            if checksum_url.is_none() && is_allowed_asset_url(url) {
                checksum_url = Some(url.to_string());
            }
            continue;
        }

        if !is_safe_asset_filename(name) || !is_allowed_asset_url(url) {
            continue;
        }

        if target_platform == "android" && !name.starts_with("WillDo_") {
            continue;
        }

        let size = asset.get("size").and_then(Value::as_u64);
        if let Some(pref) = preferred_suffix {
            if preferred_match.is_none() && name.ends_with(pref) {
                preferred_match = Some((name.to_string(), url.to_string(), size));
                continue;
            }
        }
        if let Some(fb) = fallback_suffix {
            if fallback_match.is_none() && name.ends_with(fb) {
                fallback_match = Some((name.to_string(), url.to_string(), size));
            }
        }
    }

    (preferred_match.or(fallback_match), checksum_url)
}

/// Parses standard `sha256sum` output (`<64-hex>  <filename>` or `<64-hex> *<filename>`)
/// and returns the lowercase hex digest for the exact case-sensitive `asset_name`.
/// Fails closed (`None`) if the same `asset_name` appears with conflicting digests.
pub fn parse_sha256_for_asset(sums_text: &str, asset_name: &str) -> Option<String> {
    if asset_name.is_empty() {
        return None;
    }
    let text = sums_text.strip_prefix('\u{feff}').unwrap_or(sums_text);
    let mut found: Option<String> = None;

    for line in text.lines() {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.len() < 66 {
            continue;
        }
        let Some((hash, rest)) = line.split_at_checked(64) else {
            continue;
        };
        if !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            continue;
        }
        let Some(candidate) = rest
            .strip_prefix("  ")
            .or_else(|| rest.strip_prefix(" *"))
            .or_else(|| rest.strip_prefix(" "))
        else {
            continue;
        };
        if candidate == asset_name {
            let lower = hash.to_ascii_lowercase();
            if let Some(ref prev) = found {
                if *prev != lower {
                    return None;
                }
            } else {
                found = Some(lower);
            }
        }
    }
    found
}

fn bytes_to_lower_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn compute_file_sha256(path: &Path) -> Result<(String, u64), String> {
    let mut file =
        File::open(path).map_err(|_| "Mevcut güncelleme dosyası okunamadı.".to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; DOWNLOAD_CHUNK_BYTES];
    let mut total: u64 = 0;

    loop {
        let n = file
            .read(&mut buf)
            .map_err(|_| "Mevcut güncelleme dosyası okunamadı.".to_string())?;
        if n == 0 {
            break;
        }
        total = total.saturating_add(n as u64);
        if total > MAX_UPDATE_BYTES {
            return Err("Mevcut güncelleme dosyası boyut sınırını aşıyor.".to_string());
        }
        hasher.update(&buf[..n]);
    }

    Ok((bytes_to_lower_hex(&hasher.finalize()), total))
}

fn cleanup_stale_updates(updates_dir: &Path, keep_name: &str) {
    let Ok(entries) = fs::read_dir(updates_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if file_name == keep_name {
            continue;
        }
        if file_name.ends_with(".part") || file_name.ends_with(".apk") || file_name.ends_with(".exe")
        {
            let _ = fs::remove_file(path);
        }
    }
}

fn get_following_allowed_redirects(
    agent: &ureq::Agent,
    url: &str,
    user_agent: &str,
) -> Result<ureq::Response, String> {
    if !is_allowed_asset_url(url) {
        return Err("İzin verilmeyen güncelleme indirme adresi.".to_string());
    }

    let mut current_url = url.to_string();
    for hop in 0..=MAX_REDIRECTS {
        let resp = match agent
            .get(&current_url)
            .set("User-Agent", user_agent)
            .call()
        {
            Ok(r) => r,
            Err(ureq::Error::Status(code @ (301 | 302 | 303 | 307 | 308), r)) => {
                let _ = code;
                r
            }
            Err(ureq::Error::Status(404, _)) => {
                return Err("Güncelleme dosyası sunucuda bulunamadı.".to_string());
            }
            Err(ureq::Error::Status(403 | 429, _)) => {
                return Err(
                    "GitHub istek sınırına ulaşıldı. Daha sonra tekrar deneyin.".to_string(),
                );
            }
            Err(ureq::Error::Status(code, _)) => {
                return Err(format!("Güncelleme indirilemedi (HTTP {code})."));
            }
            Err(ureq::Error::Transport(_)) => {
                return Err(
                    "Güncelleme indirilemedi. İnternet bağlantınızı kontrol edin.".to_string(),
                );
            }
        };

        let status = resp.status();
        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            if hop >= MAX_REDIRECTS {
                return Err("Güncelleme indirme yönlendirme sınırı aşıldı.".to_string());
            }
            let location = resp
                .header("location")
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "Güncelleme yönlendirme adresi eksik.".to_string())?;
            if !is_allowed_redirect_url(location) {
                return Err("İzin verilmeyen güncelleme yönlendirme adresi engellendi.".to_string());
            }
            current_url = location.to_string();
            continue;
        }

        if (200..300).contains(&status) {
            return Ok(resp);
        }

        return Err(format!("Güncelleme indirilemedi (HTTP {status})."));
    }

    Err("Güncelleme indirme yönlendirme sınırı aşıldı.".to_string())
}

/// Downloads `SHA256SUMS.txt` and the selected installer into `updates_dir`, verifying
/// the SHA-256 digest before atomically promoting `.part` to the final filename.
pub fn download_and_verify_update<F>(
    current_version: &str,
    asset_name: &str,
    asset_url: &str,
    checksum_url: &str,
    updates_dir: &Path,
    mut on_progress: F,
) -> Result<DownloadedUpdate, String>
where
    F: FnMut(u64, Option<u64>, &'static str),
{
    if !is_safe_asset_filename(asset_name) {
        return Err("Geçersiz güncelleme dosya adı.".to_string());
    }
    #[cfg(windows)]
    if !asset_name.ends_with(".exe") {
        return Err("Geçersiz Windows güncelleme dosyası.".to_string());
    }
    #[cfg(target_os = "android")]
    if !(asset_name.starts_with("WillDo_") && asset_name.ends_with(".apk")) {
        return Err("Geçersiz Android güncelleme dosyası.".to_string());
    }
    if !is_allowed_asset_url(asset_url) || !is_allowed_asset_url(checksum_url) {
        return Err("İzin verilmeyen güncelleme indirme adresi.".to_string());
    }
    let asset_tag = extract_release_tag(asset_url)
        .ok_or_else(|| "Geçersiz güncelleme indirme adresi.".to_string())?;
    let checksum_tag = extract_release_tag(checksum_url)
        .ok_or_else(|| "Geçersiz doğrulama dosyası adresi.".to_string())?;
    if asset_tag != checksum_tag {
        return Err("Güncelleme ve doğrulama dosyası sürümleri eşleşmiyor.".to_string());
    }
    if !asset_url.ends_with(&format!("/{asset_name}")) {
        return Err("Güncelleme adresi ve dosya adı eşleşmiyor.".to_string());
    }
    if !checksum_url.ends_with("/SHA256SUMS.txt") {
        return Err("Geçersiz doğrulama dosyası adı.".to_string());
    }
    if !compare_semver(current_version, asset_tag) {
        return Err("İndirilmek istenen sürüm mevcut sürümden daha yeni değil.".to_string());
    }

    let user_agent = format!("WillDo/{current_version}");

    let checksum_agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(CHECKSUM_TIMEOUT_SECS))
        .redirects(0)
        .build();

    let checksum_resp = get_following_allowed_redirects(&checksum_agent, checksum_url, &user_agent)?;
    let mut sums_bytes = Vec::new();
    checksum_resp
        .into_reader()
        .take((MAX_CHECKSUM_BYTES as u64) + 1)
        .read_to_end(&mut sums_bytes)
        .map_err(|_| "Doğrulama dosyası (SHA256SUMS.txt) okunamadı.".to_string())?;
    if sums_bytes.len() > MAX_CHECKSUM_BYTES {
        return Err("Doğrulama dosyası (SHA256SUMS.txt) beklenenden büyük.".to_string());
    }
    let sums_text = std::str::from_utf8(&sums_bytes)
        .map_err(|_| "Doğrulama dosyası (SHA256SUMS.txt) geçerli metin değil.".to_string())?;
    let expected_sha256 = parse_sha256_for_asset(sums_text, asset_name).ok_or_else(|| {
        "Bu sürüm için SHA-256 doğrulama kaydı bulunamadı. Güvenliğiniz için indirme iptal edildi."
            .to_string()
    })?;

    fs::create_dir_all(updates_dir)
        .map_err(|_| "Güncelleme önbellek klasörü oluşturulamadı.".to_string())?;

    let final_path = updates_dir.join(asset_name);
    if final_path.is_file() {
        if let Ok((existing_sha, existing_bytes)) = compute_file_sha256(&final_path) {
            if existing_sha == expected_sha256 && existing_bytes > 0 {
                cleanup_stale_updates(updates_dir, asset_name);
                on_progress(existing_bytes, Some(existing_bytes), "verifying");
                return Ok(DownloadedUpdate {
                    file_name: asset_name.to_string(),
                    file_path: final_path,
                    sha256: expected_sha256,
                    bytes: existing_bytes,
                });
            }
        }
        let _ = fs::remove_file(&final_path);
    }

    cleanup_stale_updates(updates_dir, asset_name);

    let part_path = updates_dir.join(format!("{asset_name}.part"));
    let _ = fs::remove_file(&part_path);

    let download_agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(DOWNLOAD_TIMEOUT_SECS))
        .redirects(0)
        .build();

    let resp = get_following_allowed_redirects(&download_agent, asset_url, &user_agent)?;
    let total_opt = resp
        .header("content-length")
        .and_then(|v| v.trim().parse::<u64>().ok())
        .filter(|&n| n > 0);

    if let Some(total) = total_opt {
        if total > MAX_UPDATE_BYTES {
            return Err("Güncelleme dosyası izin verilen boyut sınırını (80 MB) aşıyor.".to_string());
        }
    }

    let mut part_file = File::create(&part_path)
        .map_err(|_| "Geçici güncelleme dosyası oluşturulamadı.".to_string())?;

    let mut reader = resp.into_reader();
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; DOWNLOAD_CHUNK_BYTES];
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();
    let mut last_percent: Option<u64> = None;

    on_progress(0, total_opt, "downloading");

    loop {
        let n = match reader.read(&mut buf) {
            Ok(read) => read,
            Err(_) => {
                drop(part_file);
                let _ = fs::remove_file(&part_path);
                return Err("Güncelleme indirme sırasında bağlantı kesildi.".to_string());
            }
        };
        if n == 0 {
            break;
        }
        downloaded = downloaded.saturating_add(n as u64);
        if downloaded > MAX_UPDATE_BYTES {
            drop(part_file);
            let _ = fs::remove_file(&part_path);
            return Err("Güncelleme dosyası izin verilen boyut sınırını (80 MB) aşıyor.".to_string());
        }
        if part_file.write_all(&buf[..n]).is_err() {
            drop(part_file);
            let _ = fs::remove_file(&part_path);
            return Err("Güncelleme dosyası diske yazılamadı.".to_string());
        }
        hasher.update(&buf[..n]);

        let current_percent =
            total_opt.map(|total| (downloaded.saturating_mul(100) / total).min(100));
        let percent_jumped = match (current_percent, last_percent) {
            (Some(cur), Some(prev)) => cur.saturating_sub(prev) >= PROGRESS_MIN_PERCENT_STEP,
            (Some(_), None) => true,
            _ => false,
        };
        if last_emit.elapsed() >= PROGRESS_MIN_INTERVAL || percent_jumped {
            on_progress(downloaded, total_opt, "downloading");
            last_emit = Instant::now();
            last_percent = current_percent;
        }
    }

    if downloaded == 0 {
        drop(part_file);
        let _ = fs::remove_file(&part_path);
        return Err("İndirilen güncelleme dosyası boş.".to_string());
    }

    if part_file.flush().is_err() || part_file.sync_all().is_err() {
        drop(part_file);
        let _ = fs::remove_file(&part_path);
        return Err("Güncelleme dosyası diske kaydedilemedi.".to_string());
    }
    drop(part_file);

    on_progress(downloaded, total_opt, "verifying");
    let actual_sha256 = bytes_to_lower_hex(&hasher.finalize());
    if actual_sha256 != expected_sha256 {
        let _ = fs::remove_file(&part_path);
        return Err(
            "İndirilen güncelleme dosyasının SHA-256 doğrulaması başarısız oldu. Güvenliğiniz için dosya silindi."
                .to_string(),
        );
    }

    if fs::rename(&part_path, &final_path).is_err() {
        let _ = fs::remove_file(&part_path);
        return Err("Doğrulanan güncelleme dosyası kaydedilemedi.".to_string());
    }

    cleanup_stale_updates(updates_dir, asset_name);

    Ok(DownloadedUpdate {
        file_name: asset_name.to_string(),
        file_path: final_path,
        sha256: actual_sha256,
        bytes: downloaded,
    })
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
                    return UpdateCheckResponse::empty(
                        current_version,
                        checked_at,
                        Some("Sürüm bilgisi okunamadı.".to_string()),
                    );
                }
            };

            let tag = body
                .get("tag_name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());

            let Some(latest_tag) = tag else {
                return UpdateCheckResponse::empty(
                    current_version,
                    checked_at,
                    Some("Sürüm etiketi bulunamadı.".to_string()),
                );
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

            let target_platform = if cfg!(target_os = "android") {
                "android"
            } else if cfg!(windows) {
                "windows"
            } else {
                ""
            };
            let assets = body
                .get("assets")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let (selected_asset, checksum_url) = select_release_assets(assets, target_platform);
            let (asset_name, asset_url, asset_size) = match selected_asset {
                Some((name, url, size)) => (Some(name), Some(url), size),
                None => (None, None, None),
            };
            let can_install_in_app =
                update_available && asset_url.is_some() && checksum_url.is_some();

            UpdateCheckResponse {
                update_available,
                current_version: current_version.to_string(),
                latest_version: Some(latest_tag.to_string()),
                release_url,
                release_notes,
                checked_at,
                error: None,
                asset_name,
                asset_url,
                asset_size,
                checksum_url,
                can_install_in_app,
            }
        }
        Err(ureq::Error::Status(404, _)) => {
            UpdateCheckResponse::empty(current_version, checked_at, None)
        }
        Err(ureq::Error::Status(403 | 429, _)) => UpdateCheckResponse::empty(
            current_version,
            checked_at,
            Some("GitHub istek sınırına ulaşıldı. Daha sonra tekrar deneyin.".to_string()),
        ),
        Err(ureq::Error::Status(code, _)) => UpdateCheckResponse::empty(
            current_version,
            checked_at,
            Some(format!("Güncelleme sunucusu yanıt vermedi (HTTP {code}).")),
        ),
        Err(ureq::Error::Transport(_)) => UpdateCheckResponse::empty(
            current_version,
            checked_at,
            Some("Güncelleme kontrolü yapılamadı. İnternet bağlantınızı kontrol edin.".to_string()),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const VALID_HASH: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

    #[test]
    fn allowed_asset_and_redirect_urls() {
        let asset_url =
            "https://github.com/CenkerSipahi/WillDo/releases/download/v0.2.3/WillDo_0.2.3_x64-setup.exe";
        assert!(is_allowed_asset_url(asset_url));
        assert!(is_allowed_redirect_url(asset_url));

        let cdn_url =
            "https://objects.githubusercontent.com/github-production-release-asset-2e65be/12345?X-Amz-Signature=deadbeef&response-content-disposition=attachment";
        assert!(!is_allowed_asset_url(cdn_url));
        assert!(is_allowed_redirect_url(cdn_url));

        let release_assets_cdn =
            "https://release-assets.githubusercontent.com/github-production-release-asset/999?sp=r&sig=abc";
        assert!(!is_allowed_asset_url(release_assets_cdn));
        assert!(is_allowed_redirect_url(release_assets_cdn));

        let rejected_asset_urls = [
            "http://github.com/CenkerSipahi/WillDo/releases/download/v0.2.3/app.exe",
            "https://evil.com/CenkerSipahi/WillDo/releases/download/v0.2.3/app.exe",
            "https://github.com/CenkerSipahi/WillDo/releases/download/v0.2.3/app.exe?foo=bar",
            "https://github.com/CenkerSipahi/WillDo/releases/download/v0.2.3/app.exe#frag",
            "https://github.com/CenkerSipahi/WillDo/releases/download/v0.2.3/app%2eexe",
            "https://github.com/CenkerSipahi/WillDo/releases/download/v0.2.3/../app.exe",
            "https://github.com/CenkerSipahi/WillDo/releases/download/v0.2.3/a\\b.exe",
            "https://github.com/CenkerSipahi/WillDo/releases/download/v0.2.3/user@host.exe",
            "https://github.com/CenkerSipahi/WillDo/releases/download/",
            "https://github.com/CenkerSipahi/WillDo/releases/tag/v0.2.3",
        ];
        for bad in rejected_asset_urls {
            assert!(!is_allowed_asset_url(bad), "should reject asset url: {bad}");
        }

        let rejected_redirects = [
            "http://objects.githubusercontent.com/file?sig=1",
            "https://objects.githubusercontent.com@evil.com/file?sig=1",
            "https://evil.com/objects.githubusercontent.com/file",
            "https://objects.githubusercontent.com.evil.com/file",
            "https://objects.githubusercontent.com:443/file",
            "https://objects.githubusercontent.com/../secret?sig=1",
            "https://objects.githubusercontent.com/%2e%2e/secret?sig=1",
            "https://objects.githubusercontent.com/a/%2E%2e/b?sig=1",
            "https://objects.githubusercontent.com/file\\bad",
            "https://objects.githubusercontent.com/file with space",
            "https://release-assets.githubusercontent.com/",
        ];
        for bad in rejected_redirects {
            assert!(
                !is_allowed_redirect_url(bad),
                "should reject redirect url: {bad}"
            );
        }

        // Signed CDN query strings containing `%2e` remain allowed.
        assert!(is_allowed_redirect_url(
            "https://objects.githubusercontent.com/github-production-release-asset/1?name=WillDo%2eexe"
        ));

        assert_eq!(
            extract_release_tag(asset_url),
            Some("v0.2.3")
        );
        assert_eq!(
            extract_release_tag(
                "https://github.com/CenkerSipahi/WillDo/releases/download/v0.2.3/extra/app.exe"
            ),
            None
        );
        assert_eq!(
            extract_release_tag(
                "https://github.com/CenkerSipahi/WillDo/releases/download/onlyone"
            ),
            None
        );
    }

    #[test]
    fn safe_asset_filename_validation() {
        assert!(is_safe_asset_filename("WillDo_0.2.3_x64-setup.exe"));
        assert!(is_safe_asset_filename("WillDo_0.2.3_android-universal.apk"));
        assert!(is_safe_asset_filename("a.apk"));

        let long_name = format!("{}.exe", "a".repeat(126));
        assert!(long_name.len() > 128);

        for bad in [
            "",
            ".apk",
            ".exe",
            "../WillDo.apk",
            "WillDo..apk",
            "sub/WillDo.exe",
            "sub\\WillDo.exe",
            "WillDo 0.2.3.apk",
            "WillDo.msi",
            "WillDo.apk.txt",
            "WillDo$1.exe",
            "WillDo_TÜ.apk",
            long_name.as_str(),
        ] {
            assert!(!is_safe_asset_filename(bad), "should reject filename: {bad}");
        }
    }

    #[test]
    fn parse_sha256_for_asset_formats() {
        let upper = VALID_HASH.to_ascii_uppercase();
        let sums = format!(
            "# release checksums\n\
             {VALID_HASH}  WillDo_0.2.3_x64-setup.exe\n\
             {upper} *WillDo_0.2.3_android-universal.apk\n\
             abc123  short.apk\n\
             {VALID_HASH}  WillDo_0.2.3_x64-setup.exe.extra\n"
        );

        assert_eq!(
            parse_sha256_for_asset(&sums, "WillDo_0.2.3_x64-setup.exe").as_deref(),
            Some(VALID_HASH)
        );
        assert_eq!(
            parse_sha256_for_asset(&sums, "WillDo_0.2.3_android-universal.apk").as_deref(),
            Some(VALID_HASH)
        );
        assert_eq!(
            parse_sha256_for_asset(&sums, "willdo_0.2.3_x64-setup.exe"),
            None
        );
        assert_eq!(parse_sha256_for_asset(&sums, "short.apk"), None);
        assert_eq!(parse_sha256_for_asset(&sums, "missing.exe"), None);
        assert_eq!(parse_sha256_for_asset(&sums, ""), None);

        let wrong_len = format!("{}  file.exe", &VALID_HASH[..63]);
        assert_eq!(parse_sha256_for_asset(&wrong_len, "file.exe"), None);

        let non_hex = format!("g{}  file.exe", &VALID_HASH[1..]);
        assert_eq!(parse_sha256_for_asset(&non_hex, "file.exe"), None);

        // BOM prefix + identical duplicate lines succeed.
        let bom_and_same_dup = format!(
            "\u{feff}{VALID_HASH}  WillDo_0.2.3_x64-setup.exe\n\
             {upper}  WillDo_0.2.3_x64-setup.exe\n"
        );
        assert_eq!(
            parse_sha256_for_asset(&bom_and_same_dup, "WillDo_0.2.3_x64-setup.exe").as_deref(),
            Some(VALID_HASH)
        );

        // Conflicting duplicate lines fail closed.
        let other_hash = "0".repeat(64);
        let conflicting = format!(
            "{VALID_HASH}  WillDo_0.2.3_x64-setup.exe\n\
             {other_hash}  WillDo_0.2.3_x64-setup.exe\n"
        );
        assert_eq!(
            parse_sha256_for_asset(&conflicting, "WillDo_0.2.3_x64-setup.exe"),
            None
        );
    }

    #[test]
    fn select_release_assets_prefers_platform_specific_and_requires_checksum_url() {
        let base = "https://github.com/CenkerSipahi/WillDo/releases/download/v0.2.3";
        let assets = vec![
            json!({
                "name": "WillDo_0.2.3_debug.apk",
                "browser_download_url": format!("{base}/WillDo_0.2.3_debug.apk"),
                "size": 100
            }),
            json!({
                "name": "WillDo_0.2.3_android-universal.apk",
                "browser_download_url": format!("{base}/WillDo_0.2.3_android-universal.apk"),
                "size": 200
            }),
            json!({
                "name": "WillDo_0.2.3_portable.exe",
                "browser_download_url": format!("{base}/WillDo_0.2.3_portable.exe"),
                "size": 300
            }),
            json!({
                "name": "WillDo_0.2.3_x64-setup.exe",
                "browser_download_url": format!("{base}/WillDo_0.2.3_x64-setup.exe"),
                "size": 400
            }),
            json!({
                "name": "SHA256SUMS.txt",
                "browser_download_url": format!("{base}/SHA256SUMS.txt"),
                "size": 512
            }),
        ];

        let (android_asset, android_sums) = select_release_assets(&assets, "android");
        assert_eq!(
            android_asset,
            Some((
                "WillDo_0.2.3_android-universal.apk".to_string(),
                format!("{base}/WillDo_0.2.3_android-universal.apk"),
                Some(200)
            ))
        );
        assert_eq!(android_sums, Some(format!("{base}/SHA256SUMS.txt")));

        let (win_asset, win_sums) = select_release_assets(&assets, "windows");
        assert_eq!(
            win_asset,
            Some((
                "WillDo_0.2.3_x64-setup.exe".to_string(),
                format!("{base}/WillDo_0.2.3_x64-setup.exe"),
                Some(400)
            ))
        );
        assert_eq!(win_sums, Some(format!("{base}/SHA256SUMS.txt")));

        let (other_asset, other_sums) = select_release_assets(&assets, "");
        assert!(other_asset.is_none());
        assert_eq!(other_sums, Some(format!("{base}/SHA256SUMS.txt")));

        let without_sums = vec![json!({
            "name": "WillDo_0.2.3_x64-setup.exe",
            "browser_download_url": format!("{base}/WillDo_0.2.3_x64-setup.exe"),
            "size": 400
        })];
        let (asset_only, missing_sums) = select_release_assets(&without_sums, "windows");
        assert!(asset_only.is_some());
        assert!(missing_sums.is_none());

        let unsafe_assets = vec![
            json!({
                "name": "WillDo_0.2.3_x64-setup.exe",
                "browser_download_url": "https://evil.com/WillDo_0.2.3_x64-setup.exe",
                "size": 400
            }),
            json!({
                "name": "SHA256SUMS.txt",
                "browser_download_url": "https://evil.com/SHA256SUMS.txt",
                "size": 100
            }),
        ];
        let (blocked_asset, blocked_sums) = select_release_assets(&unsafe_assets, "windows");
        assert!(blocked_asset.is_none());
        assert!(blocked_sums.is_none());

        let foreign_apk = vec![json!({
            "name": "OtherApp_0.2.3.apk",
            "browser_download_url": format!("{base}/OtherApp_0.2.3.apk"),
            "size": 100
        })];
        let (rejected_apk, _) = select_release_assets(&foreign_apk, "android");
        assert!(rejected_apk.is_none());
    }
}
