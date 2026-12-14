<p align="center"><img src="assets/icon.svg" width="96" alt=""></p>
<h1 align="center">Halat</h1>
<p align="center">An SSH client that works with Bitwarden, needs no account and runs offline.</p>
<p align="center"><b>English</b> · <a href="README.tr.md">Türkçe</a></p>

![Halat with three SSH panes, highlighted log output, a marked production host and the file panel](docs/screenshot.png)

*Halat* is Turkish for the rope that moors a ship. It is built with Tauri, Rust ([russh](https://github.com/Eugeny/russh)) and [xterm.js](https://xtermjs.org).

> **Beta.** Halat has not had an independent security audit. Read [Security](#security) before using it for important systems.

## Features

**Connections**
- Bitwarden SSH agent, or any other SSH agent. Private keys never reach Halat.
- Bitwarden CLI (`bw`) for password and SSH key items, including self-hosted Bitwarden and Vaultwarden.
- Key files, password prompts and keyboard-interactive / 2FA logins.
- Jump host chains. Each hop has its own login and host key check.
- Agent forwarding (off by default), SOCKS5 and HTTP proxies, and OpenSSH user certificates.
- Telnet and serial port connections for network devices and consoles.
- Create an SSH key and add it to a server's `authorized_keys` from the terminal menu.
- `~/.ssh/config` import.
- OpenShift and Kubernetes: list nodes and pods, then open `oc debug` or `oc rsh` sessions.
- Docker and Podman: open a shell in a running container. Halat uses bash when the container has it, otherwise sh.

**Terminal**
- Tabs and split panes, saved layouts, and typing in several panes at once. Rename and reorder tabs, and move a pane to its own tab.
- Dropped connections reconnect by themselves, and the last tabs reopen after unlocking.
- Production hosts are clearly marked, and Halat asks before broadcasting or running snippets on them.
- `Ctrl+C` copies when text is selected and interrupts when it is not. Optional copy on select and paste warnings.
- Dragging selects text even in programs that use the mouse, such as tmux, vim or full-screen Claude Code. Hold Shift to send the mouse to the program. Programs can copy to your clipboard with OSC 52, but can never read it.
- Two layouts: a classic host list, or Termius-style host cards with an icon bar.
- Dark, light and pink themes, 12 color schemes and a scheme editor. Scheme, font and production status can be set per group or host.
- A title bar that matches the app, or the system title bar if you prefer.
- Configurable shortcuts, word highlighting, search and optional session recording.

**Tools**
- SFTP panel with drag and drop upload, a text editor, and an option to follow the terminal's folder.
- Local, remote and SOCKS5 port forwarding.
- Snippets with variables such as `{{namespace}}`.
- Optional CPU, memory and disk status for Linux servers, with nothing to install.

**Privacy**
- Encrypted vault and encrypted backups. No telemetry or cloud account. The weekly update check is off unless you turn it on.
- A local diagnostics log you can copy into a bug report.

<details><summary>Card layout with the pink theme</summary>

![Host cards with quick access to the local terminal, OpenShift and Docker](docs/cards-pink.png)
</details>

<details><summary>Short demo</summary>

![Opening hosts in split panes and browsing files](docs/demo.gif)
</details>

## Install

Download the latest version from [Releases](https://github.com/mkeroglu/halat/releases/latest) and compare its checksum with `SHA256SUMS`.

| System | File |
|---|---|
| Windows 10/11 x64 | `Halat_<version>_x64-small-setup.exe` (requires [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/), included with Windows 11) |
| Windows x64, offline | `Halat_<version>_x64-setup.exe` (about 300 MB, includes WebView2) |
| Debian / Ubuntu 22.04+ | `.deb` |
| Fedora | `.rpm` (requires WebKitGTK 4.1) |
| Other Linux, glibc 2.35+ | `.AppImage` (does not run on RHEL 9) |

The Windows files are **not code-signed**, so Windows shows "Unknown publisher". Check the SHA-256 before running them:

```powershell
Get-FileHash .\Halat_<version>_x64-small-setup.exe -Algorithm SHA256
```

If you have the [GitHub CLI](https://cli.github.com), `scripts/install-windows.ps1` (offline installer) and `scripts/install-linux.sh` download, verify and install Halat.

There is no macOS package. Halat has not been tested on macOS.

## Getting started

1. Create a master password. **It cannot be recovered.**
2. Add a host, or choose **+ > Import ~/.ssh/config**.
3. Choose how to sign in, then click the host. Check the fingerprint on the first connection.

### Bitwarden SSH agent

1. In Bitwarden desktop, create an **SSH key** item and turn on **Settings > Enable SSH agent**.
2. Add its public key to `~/.ssh/authorized_keys` on the server.
3. In Halat, choose **SSH agent** and select the key. Bitwarden asks for approval according to its settings.

On Windows, Bitwarden and the OpenSSH Authentication Agent service use the same pipe. If your keys do not appear, run these commands as administrator and restart Bitwarden:

```powershell
Stop-Service ssh-agent; Set-Service ssh-agent -StartupType Disabled
```

### Bitwarden CLI and Vaultwarden

Install [`bw`](https://bitwarden.com/help/cli/), or set its path in **Settings > Connection**. Then click **Bitwarden** at the bottom left to sign in.

- For a private CA, start Halat with `NODE_EXTRA_CA_CERTS=/path/ca.pem`.
- For SSO, API keys or new device verification, run `bw login` once in a terminal.
- After one sync, `bw` can open its local vault offline.

### OpenShift

Halat uses your existing `oc` login and kubeconfig. `oc debug` creates a **temporary privileged pod** on the node. When you finish, type `exit` until the pod is removed. Closing the pane directly may leave the pod behind.

## Shortcuts

You can change these in **Settings > Shortcuts**.

| Shortcut | Action |
|---|---|
| `Ctrl+Shift+P` | Quick connect |
| `Ctrl+Shift+D` / `E` | Split right / down |
| `Alt+Arrows` | Move between panes |
| `Ctrl+Shift+B` | Type in all panes |
| `Ctrl+Shift+X` | Files, snippets and tunnels |
| `Ctrl+Shift+C` / `V` / `F` | Copy / paste / find |
| `Ctrl+Shift+↑` / `↓` | Change font size |
| `Ctrl+Shift+L` | Lock the vault |

In programs that use the mouse, such as tmux, vim or full-screen Claude Code, dragging selects text. Hold `Shift` (`Option` on macOS) to send the mouse to the program instead. You can swap this in **Settings > Terminal**. Use `Ctrl+click` to open links.

## Security

See [SECURITY.md](SECURITY.md) to report a vulnerability.

**Saved in the encrypted vault:** hosts, tunnels, snippets, settings and trusted host keys (Argon2id + XChaCha20-Poly1305). Language and theme are stored outside the vault because the lock screen needs them.

**Never saved by Halat:** connection passwords, private keys, `BW_SESSION` and the master password. `bw` keeps its own encrypted vault. **Snippets, startup commands, a password typed into a proxy address and session recordings can contain secrets if you put them there.** All but recordings stay in the encrypted vault. Recordings are plain text and off by default. Keys you create with Halat are written only to the file you choose.

**Network:** Halat connects only to the hosts and proxies you set. The update check asks GitHub for the latest version number, and only if you turn it on. The diagnostics log stays on your computer and holds error messages, not passwords or keys.

- A changed host key blocks the connection. Unrequested forwarding channels are rejected, including agent channels when agent forwarding is off.
- **Agent forwarding lets anyone with root on that server use your keys while you are connected.** Turn it on only for servers you trust. Bitwarden asks before each signature, which limits this.
- **Telnet is not encrypted.** Use it only on a trusted management network.
- A saved password is only sent to a password prompt, never to an OTP prompt.
- File names from servers cannot write outside the download folder, and downloads never overwrite local files. Uploads ask before overwriting.
- Each tunnel uses its own SSH connection, so a stalled tunnel does not freeze terminals.
- `bw` secrets are passed through environment variables, never command-line arguments. `oc` commands do not go through a shell.

**Limits**
- Locking the vault removes its key and `BW_SESSION`, but **open SSH sessions and tunnels keep running**.
- Malware running as your user can read process memory and environment variables. Halat cannot guarantee that every temporary copy of a secret is erased. Use the SSH agent when possible.
- Tunnels that listen on addresses other than localhost have no authentication.
- `Match` and `Include` in `~/.ssh/config` are not imported.
- Programs on a server can write to your clipboard with OSC 52. Halat shows a notice each time. Turn it off in **Settings > Terminal** if you do not want this.
- Docker access usually means root access on that computer. Halat only runs `docker ps` and `docker exec`.

## What is tested

| Area | Testing |
|---|---|
| Vault, backup, file name safety, SOCKS5, settings and input logic | Unit tests on Linux and Windows for every change |
| SSH agent, jump hosts, 2FA, host key changes, all tunnel types, SFTP, server status and recording | Real OpenSSH server (2FA: test SSH server) on Linux for every change |
| Agent forwarding, user certificates, HTTP proxy, adding a key to `authorized_keys` and logging in with it | Real OpenSSH server on Linux for every change |
| Telnet and serial port | Test telnet server and a pseudo-terminal acting as the device, for every change. **Not tested with real hardware** |
| Moving a pane to a new tab and reopening the last tabs | Real app on a virtual Linux display for every change |
| Copy, paste, `Ctrl+C`, mouse selection, OSC 52, broadcast and Docker shells | Real app on a virtual Linux display for every change |
| `.deb` and `.AppImage` | Installed or started, then the app tests are run for every release |
| Small installer, `Ctrl+C` / `Ctrl+V` and broadcast on Windows | Tested manually with a 0.3.0 release candidate on Windows Server 2022 |
| `bw` with Vaultwarden | Tested manually on Linux |
| Bitwarden desktop agent on Windows | Tested manually with v0.1.0 on Windows Server 2022 |
| `oc` integration | Argument tests and a simulated `oc`. Listing contexts, nodes, namespaces and pods tested manually against a real OpenShift cluster. **`oc debug` and `oc rsh` not tested on a real cluster** |
| `.rpm`, macOS, and `bw` login with 2FA | **Not tested** |

## Development

You need Node 22.18+, current stable Rust, and the [Tauri system packages](https://v2.tauri.app/start/prerequisites/). See [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
npm ci
npm run tauri dev
npm test && npm run build
(cd src-tauri && cargo test)
```

## License

[MIT](LICENSE). Third-party components are listed in [THIRD_PARTY.md](THIRD_PARTY.md). Halat is not affiliated with Bitwarden, Red Hat or other products mentioned here.
