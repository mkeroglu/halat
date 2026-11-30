<p align="center"><img src="assets/icon.svg" width="96" alt=""></p>
<h1 align="center">Halat</h1>
<p align="center">Bitwarden entegrasyonlu, offline çalışabilen, açık kaynak SSH terminali.</p>

![Halat: üç panelde aynı anda komut çalıştırma](docs/ekran.png)

## Özellikler

- **Sunucu kayıtları:** grup, etiket, renk ve Türkçe karakter duyarsız hızlı arama.
- **Bölünmüş paneller:** yan yana ve alt alta, sürüklenebilir. Panel büyütme ve sekmeler var.
- **Tüm panellere yazma:** aynı komutu sekmedeki bütün bağlı oturumlara gönderir.
- **Bitwarden SSH Agent:** özel anahtar Bitwarden'dan çıkmaz.
- **Bitwarden CLI (`bw`):** parola ve SSH anahtarı kayıtları. Self-hosted Bitwarden ve Vaultwarden ile çalışır.
- **Diğer kimlik yöntemleri:** anahtar dosyası, sorulan parola, 2FA / keyboard-interactive.
- **Yerel terminal**, terminalde arama, yeniden bağlanma.
- Telemetri, bulut hesabı ve CDN yok. Fontlar uygulamanın içinde gelir.

## Kurulum

### Windows 10 / 11 / Server 2022 (x64)

1. [Releases](https://github.com/mkeroglu/halat/releases/latest) sayfasını GitHub hesabınla aç.
2. `Halat_<sürüm>_x64-setup.exe` dosyasını indirip çalıştır. Halat yalnızca senin kullanıcına kurulur.
   Dosya WebView2'yi de içerdiği için yaklaşık 300 MB. WebView2 kurulu değilse kurulum birkaç dakika sürebilir.

Repo indirildiyse ve [GitHub CLI](https://cli.github.com) ile giriş yapıldıysa, aşağıdaki betik indirir, SHA-256 doğrular ve kurar:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1
```

**Air-gapped makine:** `setup.exe` dosyasını taşıyıp çalıştırman yeterli. WebView2 içindedir, internet gerekmez.
`Halat-portable-x64.exe` kurulumsuz çalışır, ancak WebView2'nin sistemde kurulu olması gerekir (Windows 11'de vardır).

> Paketler kod imzalı değil. SmartScreen uyarı verirse önce dosyayı `SHA256SUMS` ile karşılaştır,
> sonra **Ek bilgi > Yine de çalıştır** seçeneğini kullan.

### Linux (x64)

```bash
./scripts/install-linux.sh                 # gh ile indirir, doğrular, kurar
./scripts/install-linux.sh ./paket.rpm     # elindeki .deb / .rpm / .AppImage dosyasını kurar
```

Paketler Ubuntu 22.04'te derlenir: **glibc 2.35+** ve deb/rpm için **WebKitGTK 4.1** gerekir.
RHEL 9 (glibc 2.34) bu paketleri çalıştıramaz.

### macOS

Hazır paket yok ve macOS'ta denenmedi. Kaynaktan derlemek için aşağıya bak.

## İlk kullanım

1. Bir **ana parola** belirle. Sunucu listesi bu parolayla şifrelenir ve **parolanın kurtarma yolu yoktur**.
2. `Ctrl+Shift+N` ile sunucu ekle ve kimlik yöntemini seç.
3. Sunucuya tıkla. İlk bağlantıda parmak izini doğrula.

### Bitwarden SSH Agent

Bitwarden masaüstünde **Ayarlar > SSH Agent'ı etkinleştir** seçeneğini aç. Halat agent'ı şu sırayla bulur:

| Platform | Adres |
|---|---|
| Hepsi | Ayarlar'da yazdığın adres |
| Linux / macOS | `~/.bitwarden-ssh-agent.sock`, sonra Flatpak, Snap ve App Store yolları, sonra `$SSH_AUTH_SOCK` |
| Windows | `\\.\pipe\openssh-ssh-agent` |

Windows'ta bu adı **OpenSSH Authentication Agent** hizmeti de kullanır. Bitwarden anahtarların görünmüyorsa
yönetici PowerShell'de hizmeti kapat, sonra Bitwarden'ı yeniden başlat:

```powershell
Stop-Service ssh-agent; Set-Service ssh-agent -StartupType Disabled
```

### Bitwarden CLI ve Vaultwarden

1. [`bw`](https://bitwarden.com/help/cli/) kur. PATH'te değilse yolunu Ayarlar'a yaz.
2. Sol alttaki **Bitwarden**'ı aç, gerekiyorsa kendi sunucunun adresini gir ve giriş yap.
3. Sunucu formunda **Bitwarden kaydı**'nı seçip kaydı ara.

- Kurum içi CA kullanıyorsan Halat'ı `NODE_EXTRA_CA_CERTS=/yol/ca.pem` ortam değişkeniyle başlat.
- `bw` bir kez eşitlendikten sonra kasasını sunucuya ulaşamadan da açabilir. İlk giriş ve eşitleme için sunucu gerekir.
- SSO, API anahtarı veya yeni cihaz doğrulaması için terminalde bir kez `bw login` çalıştır.

## Kısayollar

| Kısayol | İşlev |
|---|---|
| `Ctrl+Shift+P` | Hızlı bağlan (`Ctrl+Enter` sağa, `Ctrl+Shift+Enter` aşağı böler) |
| `Ctrl+Shift+N` / `T` | Yeni sunucu / yerel terminal |
| `Ctrl+Shift+D` / `E` | Sağa / aşağı böl |
| `Alt+Oklar` | Paneller arasında geç |
| `Ctrl+Shift+Z` / `W` | Paneli büyüt / kapat |
| `Ctrl+Shift+B` | Tüm panellere yaz |
| `Ctrl+Tab` | Sonraki sekme |
| `Ctrl+Shift+C` / `V` / `F` | Kopyala / yapıştır / terminalde ara |
| `Ctrl+Shift+S` / `L` | Kenar çubuğu / kasayı kilitle |

Sağ tık seçim varsa kopyalar, yoksa yapıştırır. Bağlantılar `Ctrl+tık` ile açılır. Ayraca çift tıklarsan paneller eşitlenir.

## Mimari

```
WebView (TypeScript + xterm.js)
   │  komutlar ↓        ↑ ham bayt kanalı
Rust çekirdeği (Tauri)
   ├── vault.rs    şifreli kasa (Argon2id + XChaCha20-Poly1305)
   ├── agent.rs    SSH agent: Unix soketi / Windows named pipe
   ├── bw.rs       bw CLI, BW_SESSION yalnızca bellekte
   ├── ssh.rs      russh: sunucu anahtarı, kimlik doğrulama, PTY
   ├── local.rs    yerel kabuk (portable-pty)
   ├── session.rs  oturumlar, akış kontrolü, kullanıcıya sorulan sorular
   └── lib.rs      Tauri komutları
```

| Arayüz dosyası | Görev |
|---|---|
| `src/layout.ts` | Bölme ağacı (saf fonksiyonlar, testli) |
| `src/workspace.ts` | Sekmeler, panel yerleşimi, tüm panellere yazma |
| `src/pane.ts` | xterm.js, oturum yaşam döngüsü, parola soruları |
| `src/dialogs.ts` | Hızlı arama, sunucu, Bitwarden ve ayar pencereleri |
| `src/main.ts` | Ana ekran, kilit, kısayollar |

- **Paneller DOM'da taşınmaz:** bölme ağacı yalnızca koordinat üretir, bu yüzden bölerken terminal durumu korunur.
- **Akış kontrolü:** arayüz çizdiği veriyi onaylar. Bekleyen veri 1 MB'ı aşarsa sunucudan okuma durur.
- **Linux'ta DOM çizici kullanılır:** WebKitGTK'da WebGL, odakta olmayan panelleri güncellemeyebiliyor.

## Güvenlik

**Diskte tutulanlar:** sunucu listesi, ayarlar ve güvenilen sunucu anahtarları. Hepsi tek bir şifreli dosyadadır
(Linux'ta `~/.local/share/io.github.mkeroglu.halat/`, Windows'ta `%APPDATA%\io.github.mkeroglu.halat\`).

**Halat'ın diske yazmadıkları:** parolalar, özel anahtarlar, `BW_SESSION` ve ana parola. `bw`, kendi şifreli kasasını kendi klasöründe tutar.

- Sırlar komut satırı argümanı olmaz. Parola ve `BW_SESSION`, `bw` sürecine ortam değişkeniyle verilir.
- Bitwarden'dan alınan sırlar arayüze gönderilmez. Elle yazdığın parolalar arayüzden Rust'a geçer.
- Sunucu anahtarı değişirse bağlantı **engellenir**.
- Kayıtlı parola yalnızca parola sorusuna yazılır, OTP sorusuna yazılmaz.
- Kasa kilitlenince kasa anahtarı ve `BW_SESSION` bellekten silinir. **Açık SSH oturumları sürer.**

**Sınırlar:**
- Aynı kullanıcıyla çalışan zararlı bir yazılım süreç belleğini veya `bw` ortam değişkenlerini okuyabilir.
- Tauri ve SSH kütüphanesindeki geçici kopyalar nedeniyle her sırrın bellekten anında silineceği garanti edilemez.
- Agent kullanımında anahtar Halat'a hiç gelmez. Mümkün olduğunda bu yöntemi seç.
- Bağımsız güvenlik denetiminden geçmedi.

`HALAT_DATA_DIR` ortam değişkeni kasa klasörünü değiştirir.

## Geliştirme

Gerekenler: Node 22.18+, güncel Rust ve [Tauri sistem bağımlılıkları](https://v2.tauri.app/start/prerequisites/).

```bash
npm ci
npm run tauri dev                          # geliştirme
npm test                                   # arayüz mantığı testleri
npm run build                              # cargo, dist klasörüne ihtiyaç duyar
(cd src-tauri && cargo test)               # Rust testleri
npm run tauri build -- --bundles nsis      # paket: nsis | deb | rpm | appimage | dmg
```

Sürüm çıkarmak için `package.json`, `src-tauri/Cargo.toml` ve `src-tauri/tauri.conf.json` dosyalarındaki sürümü
güncelle, sonra `v*` etiketi gönder. GitHub Actions paketleri derler ve Release'e ekler:

```bash
git tag v0.1.1 && git push origin v0.1.1
```

## Yol haritası

- SFTP ve port yönlendirme
- Jump host (ProxyJump) ve `~/.ssh/config` içe aktarma
- Oturum kaydı, sunucuya özel terminal teması
- macOS paketi ve kod imzalama

## Lisans

[MIT](LICENSE)
