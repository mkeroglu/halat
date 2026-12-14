//! OpenShift/Kubernetes: `oc debug node/...` ve `oc rsh` oturumları.
//! Komutlar kabuktan geçmez; her parametre ayrı argümandır ve adlar doğrulanır.

use std::{path::PathBuf, process::Stdio, time::Duration};

use portable_pty::CommandBuilder;
use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::{
    error::{Error, Result},
    tr,
};

const TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Target {
    Debug { context: String, node: String },
    Rsh { context: String, namespace: String, pod: String, container: String },
}

#[derive(Serialize)]
pub struct Pod {
    pub name: String,
    pub phase: String,
    pub containers: Vec<String>,
}

fn program(configured: &str) -> Result<PathBuf> {
    let configured = configured.trim();
    let found = if configured.is_empty() {
        which::which("oc").or_else(|_| which::which("kubectl"))
    } else {
        which::which(configured)
    };
    found.map_err(|_| {
        Error::msg(tr!(
            "oc bulunamadı. Kur ya da Ayarlar'da yolunu yaz.",
            "oc was not found. Install it or set its path in Settings."
        ))
    })
}

/// Kubernetes kaynak adı. `-` ile başlayamadığı için seçenek sanılamaz.
fn name(s: &str) -> Result<&str> {
    let ok = !s.is_empty()
        && s.len() <= 253
        && s.starts_with(|c: char| c.is_ascii_alphanumeric())
        && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.');
    if ok {
        Ok(s)
    } else {
        Err(Error::msg(tr!("Geçersiz kaynak adı", "Invalid resource name")))
    }
}

fn context_arg(context: &str) -> Option<String> {
    (!context.is_empty()).then(|| format!("--context={context}"))
}

async fn run(path: &str, context: &str, args: &[&str]) -> Result<String> {
    let mut cmd = Command::new(program(path)?);
    cmd.args(context_arg(context)).args(args).arg("--request-timeout=15s");
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let out = tokio::time::timeout(TIMEOUT, cmd.output()).await.map_err(|_| {
        Error::msg(tr!("Cluster yanıt vermedi (zaman aşımı)", "The cluster did not respond (timed out)"))
    })??;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(Error::msg(format!("oc: {}", err.lines().last().unwrap_or("?").trim())));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// `-o name` çıktısındaki "node/ad" önekini atar.
fn names(out: &str) -> Vec<String> {
    out.lines().filter_map(|l| l.trim().rsplit('/').next()).filter(|n| !n.is_empty()).map(str::to_owned).collect()
}

#[derive(Serialize)]
pub struct Contexts {
    pub current: String,
    pub all: Vec<String>,
}

pub async fn contexts(path: &str) -> Result<Contexts> {
    // Bağlam adları "/" içerebilir (proje/cluster/kullanıcı); önek atılmaz.
    let all = run(path, "", &["config", "get-contexts", "-o", "name"]).await?;
    let current = run(path, "", &["config", "current-context"]).await.unwrap_or_default();
    Ok(Contexts {
        current: current.trim().to_owned(),
        all: all.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_owned).collect(),
    })
}

pub async fn nodes(path: &str, context: &str) -> Result<Vec<String>> {
    Ok(names(&run(path, context, &["get", "nodes", "-o", "name"]).await?))
}

pub async fn namespaces(path: &str, context: &str) -> Result<Vec<String>> {
    // Yönetici olmayan OpenShift kullanıcısı namespace'leri listeleyemez ama projelerini görür.
    match run(path, context, &["get", "projects", "-o", "name"]).await {
        Ok(out) => Ok(names(&out)),
        Err(_) => Ok(names(&run(path, context, &["get", "namespaces", "-o", "name"]).await?)),
    }
}

fn parse_pods(json: &str) -> Result<Vec<Pod>> {
    let v: serde_json::Value = serde_json::from_str(json)
        .map_err(|_| Error::msg(tr!("oc çıktısı okunamadı", "Could not read the oc output")))?;
    let text = |v: &serde_json::Value| v.as_str().unwrap_or_default().to_owned();
    let items = v["items"].as_array().cloned().unwrap_or_default();
    Ok(items
        .iter()
        .map(|p| Pod {
            name: text(&p["metadata"]["name"]),
            phase: text(&p["status"]["phase"]),
            containers: p["spec"]["containers"].as_array().into_iter().flatten().map(|c| text(&c["name"])).collect(),
        })
        .collect())
}

pub async fn pods(path: &str, context: &str, namespace: &str) -> Result<Vec<Pod>> {
    let ns = format!("--namespace={}", name(namespace)?);
    parse_pods(&run(path, context, &["get", "pods", &ns, "-o", "json"]).await?)
}

fn arguments(target: &Target, kubectl: bool) -> Result<Vec<String>> {
    let mut args = vec![];
    match target {
        Target::Debug { context, node } => {
            args.extend(context_arg(context));
            let node = name(node)?;
            args.extend(["debug".to_owned(), format!("node/{node}")]);
            if kubectl {
                args.extend(["-it".to_owned(), "--image=registry.access.redhat.com/ubi9/ubi".to_owned()]);
            }
        }
        Target::Rsh { context, namespace, pod, container } => {
            args.extend(context_arg(context));
            args.push(format!("--namespace={}", name(namespace)?));
            args.push(if kubectl { "exec" } else { "rsh" }.to_owned());
            if kubectl {
                args.push("-it".to_owned());
            }
            args.push(format!("--container={}", name(container)?));
            args.push(name(pod)?.to_owned());
            if kubectl {
                args.extend(["--".to_owned(), "/bin/sh".to_owned()]);
            }
        }
    }
    Ok(args)
}

pub fn command(path: &str, target: &Target) -> Result<CommandBuilder> {
    let program = program(path)?;
    let kubectl = program.file_stem().is_some_and(|s| s.to_string_lossy().contains("kubectl"));
    let mut cmd = CommandBuilder::new(program);
    cmd.args(arguments(target, kubectl)?);
    Ok(cmd)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments_are_separate_and_names_are_checked() {
        let debug = |node: &str| Target::Debug { context: "a/b:6443/c".into(), node: node.into() };
        assert_eq!(arguments(&debug("w1.lab"), false).unwrap(), ["--context=a/b:6443/c", "debug", "node/w1.lab"]);
        for bad in ["", "--as=root", "a;id", "a b", "../x", "$(id)"] {
            assert!(arguments(&debug(bad), false).is_err(), "{bad}");
        }
        let rsh = Target::Rsh {
            context: String::new(),
            namespace: "ns".into(),
            pod: "web-1".into(),
            container: "app".into(),
        };
        assert_eq!(arguments(&rsh, false).unwrap(), ["--namespace=ns", "rsh", "--container=app", "web-1"]);
        assert_eq!(arguments(&rsh, true).unwrap().last().unwrap(), "/bin/sh");
    }

    #[test]
    fn output_is_parsed() {
        assert_eq!(names("node/a\nnode/b.lab\n\n"), ["a", "b.lab"]);
        let pods = parse_pods(
            r#"{"items":[{"metadata":{"name":"p"},"status":{"phase":"Running"},
                "spec":{"containers":[{"name":"c1"},{"name":"c2"}]}}]}"#,
        )
        .unwrap();
        assert_eq!((pods[0].name.as_str(), pods[0].containers.len()), ("p", 2));
        assert!(parse_pods("hata").is_err());
    }
}

/// Gerçek cluster'da yalnızca okuma: `HALAT_OC_CONTEXT=<context> cargo test oc::real -- --ignored`
/// debug ve rsh cluster'da pod oluşturduğu için burada çalıştırılmaz.
#[cfg(test)]
mod real {
    use super::*;

    #[tokio::test]
    #[ignore]
    async fn lists_contexts_nodes_namespaces_and_pods() {
        let Ok(context) = std::env::var("HALAT_OC_CONTEXT") else { return };
        let c = contexts("").await.unwrap();
        assert!(c.all.contains(&context), "{context} yok: {:?}", c.all);
        let nodes = nodes("", &context).await.unwrap();
        assert!(!nodes.is_empty());
        let ns = namespaces("", &context).await.unwrap();
        assert!(ns.iter().any(|n| n == "openshift-dns"), "{ns:?}");
        let pods = pods("", &context, "openshift-dns").await.unwrap();
        assert!(!pods.is_empty());
        eprintln!("{} node, {} namespace, openshift-dns'te {} pod", nodes.len(), ns.len(), pods.len());
    }
}
