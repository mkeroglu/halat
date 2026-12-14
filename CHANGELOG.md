# Changelog

## 0.5.0

**Connections**
- Agent forwarding (`ssh -A`), off by default and set per host. The host form warns that the server's root can use your keys.
- SSH through a corporate proxy: SOCKS5 or HTTP CONNECT, with optional user and password. Set it for all hosts, per host, or bypass it with `direct`.
- OpenSSH user certificates: if `id_ed25519-cert.pub` sits next to the key file, Halat logs in with the certificate.
- Telnet and serial port connections for switches, routers and server consoles. Telnet shows a warning that it is not encrypted.
- Create an Ed25519 key and add a public key to a server's `authorized_keys` from the terminal menu, like `ssh-copy-id`. The key can come from the SSH agent, a file or a new key.

**Sessions and tabs**
- Dropped SSH sessions reconnect by themselves, up to 6 times with growing waits. Esc stops it. Leaving with `exit` never reconnects.
- The last tabs reopen after unlocking. Both can be turned off in **Settings > General**.
- Rename tabs by double-clicking, reorder them by dragging, and move a pane to its own tab (`Ctrl+Shift+M`) without dropping its session.

**Support**
- A local diagnostics log, and **Settings > About > Copy diagnostics** for bug reports. It contains no passwords, keys, addresses or usernames.
- Optional weekly update check, off by default. Halat only asks GitHub for the latest version number and never installs anything itself.

**Other**
- russh 0.66.1. Its algorithms are now chosen explicitly, and a test fails if AES, Diffie-Hellman, ML-KEM, ECDSA, RSA or encrypted key files ever go missing.
- OpenShift listing was tested against a real cluster for the first time.

## 0.4.1

Fixes found while testing 0.4.0 on Windows:
- Halat no longer brings a locked Bitwarden window to the front. Before, it asked the SSH agent for its key list at startup and when opening the host form, so Bitwarden showed its unlock window and took the keyboard. Halat now only checks the connection at startup, and the host form lists keys when you click **Load keys**.
- The lock screen no longer shows "Please fill out this field" when the mouse rests over the password field.
- The copy shortcut now says so when nothing is selected, instead of doing nothing.

## 0.4.0

**Copying in tmux, vim and Claude Code**
- In programs that use the mouse, dragging now selects text. Before, the drag went to the program, so full-screen Claude Code could not be copied from. Hold Shift (Option on macOS) to send the mouse to the program, or change this in **Settings > Terminal**.
- Programs can copy to the clipboard with OSC 52. They can never read the clipboard.

**Look**
- New title bar in the app's colors, with minimize, maximize and close buttons. The system title bar is still available in **Settings > General**.
- New card layout in the style of Termius: an icon bar on the left and a host page with cards. The classic layout is still the default.
- New pink theme with matching Halat Pink and Pink Night terminal schemes.

**Docker**
- Open a shell in running Docker or Podman containers. Halat uses bash when available, otherwise sh, and can open it as root.

**Other**
- Halat asks before quitting while sessions or tunnels are open.
- Security updates: serde_json 1.0.157 (RUSTSEC-2026-0649, -0650, -0659) and p521 0.14.1 (RUSTSEC-2026-0662).

## 0.3.0

**Copy and paste**
- `Ctrl+C` copies selected text. Without a selection it interrupts the running command, as before.
- Added a right-click menu, copy on select, optional `Ctrl+V` paste, and a hint for selecting text in programs that use the mouse.
- Multi-line paste asks for confirmation. It always asks while broadcasting.

**Appearance and settings**
- Light, dark and system themes, 10 terminal color schemes and a scheme editor with live preview.
- Font, line height, cursor and scrollback settings. Scheme, font and production status can be set per group or host.
- Configurable shortcuts, word highlighting and saved layouts.
- Turkish and English interface.

**Connections and tools**
- Jump host chains, startup commands, keepalive and `~/.ssh/config` import.
- SFTP panel, local, remote and SOCKS5 tunnels, and snippets with variables.
- Server status, session recording, and `oc debug` / `oc rsh` sessions.

**Safety**
- Production hosts are marked and require confirmation before broadcast or snippets.
- Panes can be excluded from broadcast.
- Encrypted backups and master password changes.
- A second Halat window can no longer overwrite vault changes.
- Unrequested SSH forwarding channels are rejected.
- Closing several sessions or an `oc debug` session asks first.

**Fixes**
- Keys pressed in an open dialog no longer reach the button behind it.
- Long dialogs scroll instead of extending past the screen.

Vaults from 0.1 open in 0.3. **Do not go back to 0.1 after saving changes in 0.3**, because 0.1 removes the new data when it saves. Create a backup first.

## 0.1.0

First version: Bitwarden SSH agent and CLI, encrypted vault, host key checks, tabs, split panes and broadcast.
