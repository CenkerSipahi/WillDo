# Güvenlik Politikası / Security Policy

## Desteklenen Sürümler / Supported Versions

| Sürüm / Version | Destek / Supported |
| --- | --- |
| `0.1.x` | Evet / Yes |

## Yerel-Öncelikli Mimari ve Veri İzolasyonu

- **Yerel depolama (Local-First):** Görev verileri masaüstünde `%APPDATA%\WillDo\data.json` (`.bak` kurtarmalı atomik yazma), tarayıcı önizlemesinde `localStorage` (`willdo_state_v2`) içinde saklanır. Telemetri veya analitik toplanmaz.
- **Sıkı CSP (`src-tauri/tauri.conf.json`):** WebView içerik güvenliği politikası ağ bağlantılarını kapatır:
  `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'`
- **Güncelleme denetleyicisi:** Masaüstü kabuğu (`src-tauri/src/updater.rs`), yalnızca `https://api.github.com/repos/CenkerSipahi/WillDo/releases/latest` adresinden sürüm numarası kontrolü yapar; kişisel veri göndermez ve `Ayarlar → Sistem` altından kapatılabilir.
- **GitHub Gist PAT izolasyonu (kimlik bilgisi politikası):** İsteğe bağlı Gist eşitlemesi için kullanılacak GitHub `gist` kapsamlı kişisel erişim anahtarı (PAT) yalnızca yerel ve git tarafından yoksayılan `sync-credentials.json` dosyasında tutulmalıdır; **hiçbir koşulda** `data.json`, yedekler veya Gist içeriğine yazılmamalıdır.
- **İmzalama anahtarları:** Android `*.keystore` / `*.jks` dosyaları ve parolaları depoya eklenmez; CI/CD üzerinde yalnızca GitHub Repository Secrets üzerinden geçici (`$RUNNER_TEMP`) olarak kullanılır ve iş sonunda silinir.

## Güvenlik Açığı Bildirimi / Reporting a Vulnerability

Lütfen güvenlik açıklarını herkese açık GitHub Issue olarak **bildirmeyin**.

Bunun yerine **GitHub Security Advisories** üzerinden özel olarak bildirin:
- <https://github.com/CenkerSipahi/WillDo/security/advisories/new>

Mümkünse yeniden üretim adımlarını, etkilenen sürümü (`0.1.x`) ve olası etkiyi ekleyin.

---

### English Summary

- **Local-first storage:** Desktop data is stored locally in `%APPDATA%\WillDo\data.json` (with `.bak` atomic recovery); browser preview uses `localStorage`. No telemetry is collected.
- **Strict WebView CSP:** `connect-src 'none'` prevents outbound requests from frontend code. The Rust update checker only queries this repository's GitHub Releases API without personal data and can be disabled in Settings.
- **GitHub `gist` PAT isolation:** Any GitHub `gist`-scoped PAT must live exclusively in the gitignored `sync-credentials.json` file — never in `data.json`, backups, or uploaded Gists.
- **Responsible disclosure:** Report vulnerabilities privately via [GitHub Security Advisories](https://github.com/CenkerSipahi/WillDo/security/advisories/new), not public issues.
