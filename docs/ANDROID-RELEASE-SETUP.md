# Android Release İmzalama Kurulumu

`release.yml` iş akışı, `v*` etiketi gönderildiğinde (veya `workflow_dispatch` ile elle tetiklendiğinde) Android `arm64` APK üretir. Depoda kalıcı imzalama anahtarı (GitHub Secrets) tanımlı değilse iş akışı geçici bir debug anahtarıyla imzalanmış, test amaçlı yüklenebilir bir APK üretir; ancak kalıcı sürümler arası güncelleme (in-place upgrade) için tek bir release keystore oluşturulup saklanması gerekir.

## 1. Kalıcı Release Keystore Oluşturma ve Base64 Alma (Tek Komut — PowerShell)

Keystore dosyasını **kesinlikle proje klasörünün dışında** oluşturun ve güvenli bir yerde yedekleyin (ör. parola yöneticisi).

```powershell
$ks = "$env:USERPROFILE\willdo-release.keystore"; keytool -genkeypair -v -keystore $ks -alias willdo -keyalg RSA -keysize 2048 -validity 10000 -storetype PKCS12; [Convert]::ToBase64String([IO.File]::ReadAllBytes($ks)) | Set-Clipboard; Write-Host "Base64 panoya kopyalandi: $ks"
```

> **Not:** `keytool` komutu sizden keystore parolası (`ANDROID_KEYSTORE_PASSWORD`), anahtar parolası (`ANDROID_KEY_PASSWORD`) ve sertifika bilgileri (CN, O, C vb.) ister. PKCS12 biçiminde iki parolayı aynı girebilirsiniz. `keytool` JDK 17 ile gelir (`java -version` ile doğrulayın).

## 2. GitHub Secrets Tanımlama

Depoda **Settings → Secrets and variables → Actions → New repository secret** yolunu izleyerek şu 4 secret'ı ekleyin:

| Secret Adı | Değer |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Yukarıdaki komutun panoya kopyaladığı tek satırlık Base64 metin |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore oluştururken girdiğiniz depo parolası |
| `ANDROID_KEY_ALIAS` | `willdo` (komutta farklı alias kullandıysanız o değer) |
| `ANDROID_KEY_PASSWORD` | Anahtar parolası (PKCS12 ile genellikle keystore parolasıyla aynıdır) |

> **Güvenlik:** Keystore dosyasını (`*.keystore`, `*.jks`) ve parolalarını asla Git deposuna eklemeyin. `.gitignore` bu uzantıları otomatik yoksayar. CI iş akışı anahtarı yalnızca `$RUNNER_TEMP` içinde geçici olarak çözer ve `if: always()` adımında siler.

## 3. Sürüm Yayınlama (Release Tetikleme)

```bash
git tag v0.1.0
git push origin v0.1.0
```

Bu işlem `.github/workflows/release.yml` dosyasını çalıştırır ve Release sayfasına şu dosyaları ekler:
- `WillDo_<sürüm>_x64-setup.exe` (Windows NSIS)
- `WillDo_<sürüm>_android-arm64.apk` (Android arm64)
- `SHA256SUMS.txt` (SHA-256 doğrulama özetleri)

## 4. `SHA256SUMS.txt` Doğrulama

### Windows (PowerShell)

```powershell
Get-FileHash .\WillDo_0.1.0_x64-setup.exe -Algorithm SHA256
Get-FileHash .\WillDo_0.1.0_android-arm64.apk -Algorithm SHA256
Get-Content .\SHA256SUMS.txt
```

Üretilen `Hash` değerleri (büyük/küçük harf duyarsız) `SHA256SUMS.txt` içindeki satırlarla birebir eşleşmelidir.

### Linux / macOS

```bash
sha256sum -c SHA256SUMS.txt
```

Her iki dosya için `OK` çıktısı görülmelidir.

## 5. Keystore Yedekleme Uyarısı

Release keystore dosyasını veya parolasını kaybederseniz, kullanıcıların cihazındaki mevcut WillDo uygulamasını veri kaybetmeden üzerine kurarak güncelleyemezsiniz. Şifreli bir yedek tutun.
