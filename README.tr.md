<p align="center"><img src="assets/icon.svg" width="96" alt=""></p>
<h1 align="center">Halat</h1>
<p align="center">Bitwarden ile çalışan, hesap istemeyen, offline kullanılabilen SSH istemcisi.</p>
<p align="center"><a href="README.md">English</a> · <b>Türkçe</b></p>

![Üç SSH paneli, vurgulanmış log, işaretli üretim sunucusu ve dosya paneliyle Halat](docs/screenshot.png)

> **Beta.** Halat bağımsız bir güvenlik denetiminden geçmedi. Önemli sistemlerde kullanmadan önce [Güvenlik](#güvenlik) bölümünü oku.

## Özellikler

**Bağlantı**
- Bitwarden SSH agent veya başka bir SSH agent. Özel anahtar Halat'a hiç gelmez.
- Parola ve SSH anahtarı kayıtları için Bitwarden CLI (`bw`). Self-hosted Bitwarden ve Vaultwarden ile çalışır.
- Anahtar dosyası, parola sorma ve keyboard-interactive / 2FA.
- Jump host zinciri. Her sunucunun kimliği ve sunucu anahtarı ayrı doğrulanır.
- Agent iletimi (varsayılan kapalı), SOCKS5 ve HTTP vekil sunucu, OpenSSH kullanıcı sertifikaları.
- Ağ cihazları ve konsollar için Telnet ve seri port.
- Terminal menüsünden SSH anahtarı oluşturma ve sunucunun `authorized_keys` dosyasına ekleme.
- `~/.ssh/config` içe aktarma.
- OpenShift ve Kubernetes: node ve pod'ları listeleyip `oc debug` veya `oc rsh` açma.
- Docker ve Podman: çalışan container'da kabuk açma. Varsa bash, yoksa sh kullanılır.

**Terminal**
- Sekmeler, bölünmüş paneller, kayıtlı düzenler ve birden fazla panele aynı anda yazma. Sekmeye ad verme, sürükleyip sıralama, paneli kendi sekmesine taşıma.
- Kopan bağlantı kendiliğinden yeniden kurulur, kasa açılınca son sekmeler geri gelir.
- Üretim sunucuları belirgin işaretlenir. Yayın ve snippet öncesinde onay istenir.
- Metin seçiliyken `Ctrl+C` kopyalar, değilse komutu durdurur. Seçince kopyalama ve yapıştırma uyarısı ayarlanabilir.
- tmux, vim veya tam ekran Claude Code gibi fareyi kullanan programlarda da sürükleme metin seçer. Fareyi programa göndermek için Shift'i basılı tut. Programlar OSC 52 ile panoya yazabilir, panoyu okuyamaz.
- İki düzen: klasik sunucu listesi veya simge çubuğuyla Termius tarzı sunucu kartları.
- Koyu, açık ve pembe tema, 12 renk şeması ve şema düzenleyici. Şema, font ve üretim işareti grup veya sunucu bazında ayarlanabilir.
- Uygulamayla aynı renkte başlık çubuğu, istenirse işletim sisteminin başlık çubuğu.
- Değiştirilebilir kısayollar, kelime vurgulama, arama ve isteğe bağlı oturum kaydı.

**Araçlar**
- SFTP: sürükleyip yükleme, metin düzenleyici ve terminalin klasörünü izleme.
- Yerel, uzak ve SOCKS5 port yönlendirme.
- `{{namespace}}` gibi değişkenlerle snippet.
- Linux sunucularda isteğe bağlı CPU, RAM ve disk durumu. Sunucuya bir şey kurulmaz.

**Gizlilik**
- Şifreli kasa ve yedek. Telemetri ve bulut hesabı yok. Haftalık güncelleme denetimi sen açmadıkça kapalı.
- Hata bildirmek için kopyalanabilen yerel tanı günlüğü.

## Kurulum

Son sürümü [Releases](https://github.com/mkeroglu/halat/releases/latest) sayfasından indir ve SHA-256 değerini `SHA256SUMS` ile karşılaştır.

| Sistem | Dosya |
|---|---|
| Windows 10/11 x64 | `Halat_<sürüm>_x64-small-setup.exe` ([WebView2](https://developer.microsoft.com/microsoft-edge/webview2/) gerekir, Windows 11'de vardır) |
| Windows x64, offline | `Halat_<sürüm>_x64-setup.exe` (yaklaşık 300 MB, WebView2 içinde) |
| Debian / Ubuntu 22.04+ | `.deb` |
| Fedora | `.rpm` (WebKitGTK 4.1 gerekir) |
| Diğer Linux, glibc 2.35+ | `.AppImage` (RHEL 9'da çalışmaz) |

Windows dosyaları **kod imzalı değildir**, bu yüzden "Bilinmeyen yayıncı" uyarısı çıkar. Çalıştırmadan önce SHA-256 değerini kontrol et:

```powershell
Get-FileHash .\Halat_<sürüm>_x64-small-setup.exe -Algorithm SHA256
```

[GitHub CLI](https://cli.github.com) kuruluysa `scripts/install-windows.ps1` (offline kurulum) ve `scripts/install-linux.sh` Halat'ı indirir, doğrular ve kurar.

macOS paketi yoktur, Halat macOS'ta denenmedi.

## İlk kullanım

1. Ana parola belirle. **Kurtarma yolu yoktur.**
2. Sunucu ekle veya **+ > ~/.ssh/config içe aktar**'ı seç.
3. Kimlik yöntemini seçip sunucuya tıkla. İlk bağlantıda parmak izini doğrula.

### Bitwarden SSH agent

1. Bitwarden masaüstünde **SSH key** kaydı oluştur ve **Settings > Enable SSH agent** seçeneğini aç.
2. Public key'i sunucudaki `~/.ssh/authorized_keys` dosyasına ekle.
3. Halat'ta **SSH agent**'ı ve anahtarını seç. Bitwarden, kendi ayarına göre onay ister.

Windows'ta Bitwarden ile OpenSSH Authentication Agent hizmeti aynı boruyu kullanır. Anahtarların görünmüyorsa yönetici PowerShell'de şunu çalıştır ve Bitwarden'ı yeniden başlat:

```powershell
Stop-Service ssh-agent; Set-Service ssh-agent -StartupType Disabled
```

### Bitwarden CLI ve Vaultwarden

[`bw`](https://bitwarden.com/help/cli/) kur veya yolunu **Ayarlar > Bağlantı**'ya yaz. Sonra sol alttaki **Bitwarden**'dan giriş yap.

- Kurum içi CA için Halat'ı `NODE_EXTRA_CA_CERTS=/yol/ca.pem` ile başlat.
- SSO, API anahtarı veya yeni cihaz doğrulaması için terminalde bir kez `bw login` çalıştır.
- Bir kez eşitlendikten sonra `bw`, yerel kasasını offline açabilir.

### OpenShift

Halat mevcut `oc` girişini ve kubeconfig dosyanı kullanır. `oc debug`, node üzerinde **geçici ve yetkili bir pod** açar. İşin bitince pod silinene kadar `exit` yaz. Paneli doğrudan kapatırsan pod kalabilir.

## Kısayollar

**Ayarlar > Kısayollar** bölümünden değiştirilebilir.

| Kısayol | İşlev |
|---|---|
| `Ctrl+Shift+P` | Hızlı bağlan |
| `Ctrl+Shift+D` / `E` | Sağa / aşağı böl |
| `Alt+Oklar` | Paneller arasında geç |
| `Ctrl+Shift+B` | Tüm panellere yaz |
| `Ctrl+Shift+X` | Dosyalar, snippet'ler ve tüneller |
| `Ctrl+Shift+C` / `V` / `F` | Kopyala / yapıştır / ara |
| `Ctrl+Shift+↑` / `↓` | Yazı boyutu |
| `Ctrl+Shift+L` | Kasayı kilitle |

tmux, vim ve tam ekran Claude Code gibi fareyi kullanan programlarda sürükleme metin seçer. Fareyi programa göndermek için `Shift`'i (macOS'ta `Option`) basılı tut. Bu davranışı **Ayarlar > Terminal** bölümünden tersine çevirebilirsin. Bağlantıları `Ctrl+tık` açar.

## Güvenlik

Açık bildirmek için [SECURITY.md](SECURITY.md) dosyasına bak.

**Şifreli kasada tutulanlar:** sunucular, tüneller, snippet'ler, ayarlar ve güvenilen sunucu anahtarları (Argon2id + XChaCha20-Poly1305). Dil ve tema, kilit ekranında gerektiği için kasanın dışında tutulur.

**Halat'ın kaydetmedikleri:** bağlantı parolaları, özel anahtarlar, `BW_SESSION` ve ana parola. `bw` kendi şifreli kasasını tutar. **Snippet, başlangıç komutu, vekil adresine yazılan parola ve oturum kayıtlarına sır yazılırsa veya ekranda sır görünürse bunlar da kaydedilir.** Oturum kaydı dışındakiler şifreli kasada durur. Oturum kaydı düz metindir ve varsayılan olarak kapalıdır. Halat ile oluşturulan anahtarlar yalnızca seçtiğin dosyaya yazılır.

**Ağ:** Halat yalnızca senin girdiğin sunuculara ve vekillere bağlanır. Güncelleme denetimi, sen açarsan GitHub'a yalnızca son sürüm numarasını sorar. Tanı günlüğü bilgisayarında kalır; hata mesajı tutar, parola ve anahtar tutmaz.

- Sunucu anahtarı değişirse bağlantı engellenir. İstenmeyen yönlendirme kanalları reddedilir; agent iletimi kapalıyken agent kanalı da.
- **Agent iletimi açıkken o sunucuda root olan herkes, bağlı kaldığın sürece anahtarlarını kullanabilir.** Yalnızca güvendiğin sunucuda aç. Bitwarden her imzadan önce onay sorduğu için bu riski sınırlar.
- **Telnet şifresizdir.** Yalnızca güvenli yönetim ağında kullan.
- Kayıtlı parola yalnızca parola sorusuna yazılır, OTP sorusuna yazılmaz.
- Sunucudaki dosya adları indirme klasörünün dışına yazamaz. İndirme var olan dosyayı değiştirmez, yükleme önce sorar.
- Her tünel ayrı SSH bağlantısı kullanır, takılan tünel terminali dondurmaz.
- Sırlar `bw`'ye komut satırıyla değil ortam değişkeniyle verilir. `oc` komutları shell'den geçmez.

**Sınırlar**
- Kilitleme, kasa anahtarını ve `BW_SESSION`'ı bellekten siler. **Açık SSH oturumları ve tüneller sürer.**
- Aynı kullanıcıyla çalışan zararlı yazılım belleği ve ortam değişkenlerini okuyabilir. Sırların her geçici kopyasının silineceği garanti edilemez. Mümkünse SSH agent kullan.
- localhost dışını dinleyen tünellerde kimlik doğrulama yoktur.
- `~/.ssh/config` içindeki `Match` ve `Include` içe aktarılmaz.
- Sunucudaki programlar OSC 52 ile panona yazabilir. Halat her seferinde bildirim gösterir. İstemiyorsan **Ayarlar > Terminal** bölümünden kapat.
- Docker erişimi genelde o bilgisayarda root yetkisi demektir. Halat yalnızca `docker ps` ve `docker exec` çalıştırır.

## Neler test edildi?

| Alan | Test |
|---|---|
| Kasa, yedek, dosya adı güvenliği, SOCKS5, ayar ve girdi mantığı | Her değişiklikte Linux ve Windows'ta birim test |
| SSH agent, jump host, 2FA, anahtar değişikliği, tüm tünel türleri, SFTP, sunucu durumu, kayıt | Her değişiklikte Linux'ta gerçek OpenSSH (2FA: test SSH sunucusu) |
| Agent iletimi, kullanıcı sertifikası, HTTP vekil, `authorized_keys`'e anahtar ekleyip onunla girme | Her değişiklikte Linux'ta gerçek OpenSSH |
| Telnet ve seri port | Her değişiklikte test telnet sunucusu ve cihaz gibi davranan sahte terminal. **Gerçek donanımla denenmedi** |
| Paneli yeni sekmeye taşıma, son sekmeleri geri getirme | Her değişiklikte sanal Linux ekranında gerçek uygulama |
| Kopyala/yapıştır, `Ctrl+C`, fareyle seçim, OSC 52, yayın, Docker kabuğu | Her değişiklikte sanal Linux ekranında gerçek uygulama |
| `.deb` ve `.AppImage` | Her sürümde kurulur veya başlatılır, ardından arayüz testleri çalışır |
| Windows'ta küçük kurulum, `Ctrl+C` / `Ctrl+V` ve yayın | 0.3.0 sürüm adayıyla Windows Server 2022'de elle |
| `bw` ve Vaultwarden | Linux'ta elle |
| Windows'ta Bitwarden masaüstü agent'ı | v0.1.0 ile Windows Server 2022'de elle |
| `oc` | Argüman testleri ve sahte `oc`. Context, node, namespace ve pod listesi gerçek OpenShift cluster'ında elle. **`oc debug` ve `oc rsh` gerçek cluster'da denenmedi** |
| `.rpm`, macOS ve 2FA ile `bw` girişi | **Denenmedi** |

## Geliştirme

Node 22.18+, güncel kararlı Rust ve [Tauri sistem paketleri](https://v2.tauri.app/start/prerequisites/) gerekir. Ayrıntılar: [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
npm ci
npm run tauri dev
npm test && npm run build
(cd src-tauri && cargo test)
```

## Lisans

[MIT](LICENSE). Üçüncü taraf bileşenler [THIRD_PARTY.md](THIRD_PARTY.md) dosyasındadır. Halat'ın Bitwarden, Red Hat veya burada adı geçen diğer ürünlerle bağlantısı yoktur.
