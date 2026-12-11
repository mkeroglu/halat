//! Yerel Docker veya Podman container'larında kabuk açma.
//! Komutlar kabuktan geçmez; container kimliği doğrulanır ve ayrı argüman olarak verilir.

use std::{path::PathBuf, process::Stdio, time::Duration};

use portable_pty::CommandBuilder;
use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::{
    error::{Error, Result},
    tr,
};

const TIMEOUT: Duration = Duration::from_secs(15);

/// Container'da bash varsa onu, yoksa sh'yi açar. Bu metin container içinde çalışır.
const AUTO_SHELL: &str = "if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi";

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub container: String,
    /// Boşsa otomatik (bash, yoksa sh)
    #[serde(default)]
    pub shell: String,
    #[serde(default)]
    pub root: bool,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Container {
    pub id: String,
    pub name: String,
    pub image: String,
    pub state: String,
    pub status: String,
}

#[derive(Serialize)]
pub struct Listing {
    /// "docker" | "podman"
    pub engine: String,
    pub containers: Vec<Container>,
}

fn program(configured: &str) -> Result<PathBuf> {
    let configured = configured.trim();
    let found = if configured.is_empty() {
        which::which("docker").or_else(|_| which::which("podman"))
    } else {
        which::which(configured)
    };
    found.map_err(|_| {
        Error::msg(tr!(
            "Docker veya Podman bulunamadı. Kur ya da Ayarlar'da yolunu yaz.",
            "Docker or Podman was not found. Install it or set its path in Settings."
        ))
    })
}

/// Container kimliği veya adı. `-` ile başlayamadığı için seçenek sanılamaz.
fn container_name(s: &str) -> Result<&str> {
    let ok = !s.is_empty()
        && s.len() <= 128
        && s.starts_with(|c: char| c.is_ascii_alphanumeric())
        && s.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c));
    ok.then_some(s).ok_or_else(|| Error::msg(tr!("Geçersiz container adı", "Invalid container name")))
}

/// Kabuk adı ya da mutlak yolu: /bin/bash, zsh, ash...
fn shell_name(s: &str) -> Result<&str> {
    let ok = s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || "/_.-".contains(c)) && !s.starts_with('-');
    ok.then_some(s).ok_or_else(|| Error::msg(tr!("Geçersiz kabuk adı", "Invalid shell name")))
}

fn engine_name(program: &std::path::Path) -> String {
    let stem = program.file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
    if stem.contains("podman") { "podman" } else { "docker" }.into()
}

/// Docker ve Podman aynı şablonu destekler.
const FORMAT: &str = "{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}";

fn parse(out: &str) -> Vec<Container> {
    out.lines()
        .filter_map(|line| {
            let f: Vec<&str> = line.split('\t').collect();
            let [id, name, image, state, status] = f[..] else { return None };
            Some(Container {
                id: id.trim().into(),
                name: name.trim().into(),
                image: image.trim().into(),
                state: state.trim().to_lowercase(),
                status: status.trim().into(),
            })
        })
        .filter(|c| container_name(&c.id).is_ok())
        .collect()
}

pub async fn list(path: &str, all: bool) -> Result<Listing> {
    let program = program(path)?;
    let mut cmd = Command::new(&program);
    cmd.args(["ps", "--no-trunc", "--format", FORMAT]);
    if all {
        cmd.arg("--all");
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let out = tokio::time::timeout(TIMEOUT, cmd.output())
        .await
        .map_err(|_| Error::msg(tr!("Docker yanıt vermedi (zaman aşımı)", "Docker did not respond (timed out)")))??;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let line = err.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("?").trim();
        return Err(Error::msg(format!("{}: {line}", engine_name(&program))));
    }
    Ok(Listing { engine: engine_name(&program), containers: parse(&String::from_utf8_lossy(&out.stdout)) })
}

fn arguments(t: &Target) -> Result<Vec<String>> {
    let mut args = vec!["exec".to_owned(), "-it".to_owned()];
    if t.root {
        args.extend(["--user".to_owned(), "0".to_owned()]);
    }
    args.push(container_name(&t.container)?.to_owned());
    let shell = t.shell.trim();
    if shell.is_empty() {
        args.extend(["sh".to_owned(), "-c".to_owned(), AUTO_SHELL.to_owned()]);
    } else {
        args.push(shell_name(shell)?.to_owned());
    }
    Ok(args)
}

pub fn command(path: &str, t: &Target) -> Result<CommandBuilder> {
    let mut cmd = CommandBuilder::new(program(path)?);
    cmd.args(arguments(t)?);
    Ok(cmd)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(container: &str, shell: &str, root: bool) -> Target {
        Target { container: container.into(), shell: shell.into(), root }
    }

    #[test]
    fn arguments_are_separate_and_names_are_checked() {
        let args = arguments(&target("web-1", "", false)).unwrap();
        assert_eq!(args[..3], ["exec", "-it", "web-1"]);
        assert_eq!(args[3..5], ["sh", "-c"]);
        assert_eq!(
            arguments(&target("a1b2", "/bin/zsh", true)).unwrap(),
            ["exec", "-it", "--user", "0", "a1b2", "/bin/zsh"]
        );
        for bad in ["", "-u", "--privileged", "a b", "a;id", "$(id)", "../x"] {
            assert!(arguments(&target(bad, "", false)).is_err(), "{bad}");
        }
        for bad in ["bash -c id", "-c", "a;b", "$(x)"] {
            assert!(arguments(&target("web", bad, false)).is_err(), "{bad}");
        }
    }

    #[test]
    fn listing_is_parsed() {
        let out = "abc123\tweb\tnginx:1.27\trunning\tUp 3 hours\n\
                   def456\tdb\tpostgres:16\tExited\tExited (0) 2 days ago\nbozuk satır\n-x\ta\tb\tc\td\n";
        let c = parse(out);
        assert_eq!(c.len(), 2);
        assert_eq!((c[0].name.as_str(), c[0].state.as_str()), ("web", "running"));
        assert_eq!(c[1].state, "exited");
    }
}
