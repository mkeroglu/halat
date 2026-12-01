# Security policy

Halat handles SSH connections, so please report security problems **privately**. Do not open a public issue.

1. Open the repository's **Security** tab and choose **Report a vulnerability**.
2. Include the Halat version, operating system, impact and steps to reproduce.
3. **Do not include real passwords, keys, tokens, host names or vault files.** Use test data.

Only the latest release receives security fixes. This is a volunteer project without guaranteed response times. Please allow time for a fix before publishing details.

## In scope

Examples include:
- Reading the vault without its password, or changing it without detection
- Secrets being written to disk, logs or command-line arguments
- Bypassing host key checks
- A malicious server writing outside the download folder, running code, or opening unrequested connections
- Remote content running code in the app

## Known limits

- Malware running as the same user can access process memory and environment variables.
- Locking the vault does not close open SSH sessions or tunnels.
- Session recordings are plain text and can contain anything shown on screen.
- Releases are not code-signed.
- Halat has not had an independent security audit.

---

**Türkçe:** Güvenlik açıklarını herkese açık issue olarak değil, **Security > Report a vulnerability** üzerinden özel olarak bildir. Gerçek parola, anahtar, sunucu adı veya kasa dosyası paylaşma.
