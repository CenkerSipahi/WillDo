# Third-Party Notices — WillDo v0.1.0

WillDo is licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** — see [`LICENSE`](../LICENSE).

This project uses the following direct open-source Rust and Tauri v2 dependencies (all MIT and/or Apache-2.0 licensed, GPL-3.0 compatible):

| Crate | Version | License | Purpose | Source |
|---|---|---|---|---|
| `tauri` | `2` (`tray-icon`, `image-png`) | `Apache-2.0 OR MIT` | Desktop shell, WebView2 runtime integration, system tray | https://github.com/tauri-apps/tauri |
| `tauri-build` | `2` | `Apache-2.0 OR MIT` | Build-time capability & resource code generation | https://github.com/tauri-apps/tauri |
| `tauri-plugin-single-instance` | `2` | `Apache-2.0 OR MIT` | Enforces single running instance and focuses existing window | https://github.com/tauri-apps/plugins-workspace |
| `tauri-plugin-global-shortcut` | `2` | `Apache-2.0 OR MIT` | Global keyboard shortcut (`Ctrl+Shift+Space`) for Quick Add | https://github.com/tauri-apps/plugins-workspace |
| `tauri-plugin-autostart` | `2` | `Apache-2.0 OR MIT` | Windows login autostart registration (`--autostart`) | https://github.com/tauri-apps/plugins-workspace |
| `tauri-plugin-notification` | `2` | `Apache-2.0 OR MIT` | Native OS reminder notifications | https://github.com/tauri-apps/plugins-workspace |
| `tauri-plugin-dialog` | `2` | `Apache-2.0 OR MIT` | Native Save/Open file dialogs for JSON backup/restore | https://github.com/tauri-apps/plugins-workspace |
| `tauri-plugin-opener` | `2` | `MIT OR Apache-2.0` | Opens strictly allowlisted GitHub release URLs in the default browser (Rust-side only; no WebView capability) | https://github.com/tauri-apps/plugins-workspace |
| `ureq` | `2` (`json`) | `MIT OR Apache-2.0` | Privacy-first Rust HTTP client for manual/optional GitHub release checks (`connect-src 'none'` preserved in WebView) | https://github.com/algesten/ureq |
| `serde` | `1` (`derive`) | `MIT OR Apache-2.0` | Data serialization and deserialization | https://github.com/serde-rs/serde |
| `serde_json` | `1` | `MIT OR Apache-2.0` | JSON parsing and atomic persistence validation | https://github.com/serde-rs/json |
| `chrono` | `0.4` (`serde`) | `MIT OR Apache-2.0` | Local date/time and UTC timestamp comparison | https://github.com/chronotope/chrono |
| `uuid` | `1` (`v4`) | `Apache-2.0 OR MIT` | Unique task ID generation for quick-add tasks | https://github.com/uuid-rs/uuid |

## Compatibility Note

The **Apache-2.0** and **MIT** licenses are compatible with **GPL-3.0-or-later** per the Free Software Foundation license compatibility guidelines. Transitive Rust dependencies resolved by Cargo are recorded in `src-tauri/Cargo.lock` once compiled.

## Frontend

WillDo's frontend (`src/`) uses zero third-party npm packages or bundlers (vanilla HTML/CSS/ES modules).

## Brand Assets

WillDo's app and tray icons (`src-tauri/icons/`) are derived from original SVG brand artwork created for WillDo (`brand/concepts/concept-1-focus-halo.svg` and `concept-1-focus-halo-tray.svg`).
