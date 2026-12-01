# Contributing

Issues and pull requests are welcome in English or Turkish. Please open an issue before starting a large change. Never include real credentials, host names or vault files.

## Project layout

| Path | Purpose |
|---|---|
| `src-tauri/src/vault.rs`, `model.rs` | Encrypted storage and data model |
| `src-tauri/src/ssh.rs` | Connections, jump hosts, host keys and authentication |
| `src-tauri/src/tunnel.rs`, `sftp.rs`, `remote.rs` | Port forwarding, files, server status |
| `src-tauri/src/agent.rs`, `bw.rs`, `oc.rs` | SSH agent, Bitwarden CLI, OpenShift |
| `src-tauri/src/e2e.rs` | Tests against a real OpenSSH server |
| `src/input.ts`, `keys.ts`, `prefs.ts`, `layout.ts` | UI logic without DOM, tested in `tests/` |
| `src/pane.ts`, `workspace.ts` | Terminal panes, tabs, splits and broadcast |
| `src/files.ts`, `tunnels.ts`, `snippets.ts`, `openshift.ts` | Tools |

## Checks

```bash
npm ci && npm test && npm run build
cd src-tauri
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
cargo test e2e -- --ignored --test-threads=1      # Linux, needs OpenSSH server
cd .. && npx tauri build --debug --no-bundle
scripts/e2e-gui.sh src-tauri/target/debug/halat   # Linux, requirements are listed in the script
```

## Rules

- Secrets must never be saved, logged, sent to the webview, or passed as command-line arguments. Passwords typed by the user may go from the webview to Rust.
- Treat everything from servers as untrusted, including file names, error messages and terminal output.
- Add UI text in both languages with `L("Türkçe", "English")` in TypeScript or `tr!("Türkçe", "English")` in Rust.
- New vault fields need defaults so older vaults still open.
- Add a test for behavior changes and bug fixes.
- The app must work offline. Do not add telemetry, CDNs or background network requests.
- Code comments are currently in Turkish. New comments may be in English.

After changing dependencies, update the license list:

```bash
cargo metadata --format-version 1 --locked --manifest-path src-tauri/Cargo.toml | node scripts/third-party.mjs
```

## Releasing

1. Update the version in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, then run `npm install` and `cargo check` to update the lock files.
2. Add a section for the version to `CHANGELOG.md`.
3. Push a tag such as `v0.3.1`. GitHub Actions tests, packages and publishes it.
