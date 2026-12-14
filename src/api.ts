// Rust komutlarının tipli karşılıkları. Sırlar bu katmandan geriye dönmez.
import { Channel, invoke } from "@tauri-apps/api/core";
import type { Overrides } from "./prefs";

export type Auth =
  | { kind: "agent"; fingerprint?: string | null }
  | { kind: "bitwarden"; itemId: string; itemName: string }
  | { kind: "keyFile"; path: string }
  | { kind: "password" };

export interface Host {
  id: string;
  name: string;
  address: string;
  port: number;
  user: string;
  group: string;
  tags: string[];
  color: string;
  auth: Auth;
  /** Önce bağlanılacak sunucunun kimliği; boşsa doğrudan bağlanılır. */
  jumpHost: string;
  startup: string;
  keepaliveSecs: number | null;
  overrides: Overrides | null;
  /** Eski kayıtlarda yok: ssh sayılır. */
  protocol?: Protocol;
  /** Seri port hızı */
  baud?: number;
  /** ssh -A: sunucu, anahtarların için agent'a erişebilir. */
  forwardAgent?: boolean;
  /** Boş: genel ayar, "direct": vekilsiz */
  proxy?: string;
}

export type Protocol = "ssh" | "telnet" | "serial";
export const protocolOf = (h: Pick<Host, "protocol">): Protocol => h.protocol ?? "ssh";

/** Listelerde görünen kısa adres: kullanıcı@adres, telnet://adres, COM3 · 9600 */
export function hostLabel(x: Pick<Host, "protocol" | "user" | "address" | "port" | "baud">, withPort = false): string {
  switch (protocolOf(x)) {
    case "telnet":
      return `telnet://${x.address}${x.port !== 23 || withPort ? `:${x.port}` : ""}`;
    case "serial":
      return `${x.address} · ${x.baud || 9600}`;
    default:
      return `${x.user ? `${x.user}@` : ""}${x.address}${withPort ? `:${x.port}` : ""}`;
  }
}

export interface Tunnel {
  id: string;
  name: string;
  hostId: string;
  kind: "local" | "remote" | "dynamic";
  bindAddress: string;
  bindPort: number;
  targetHost: string;
  targetPort: number;
}

export interface RemoteEntry {
  name: string;
  dir: boolean;
  link: boolean;
  size: number;
  modified: number;
  mode: number;
}

export type TransferEvent =
  | { type: "update"; file: string; done: number; total: number }
  | { type: "done" }
  | { type: "failed"; error: string };

export interface Stats {
  supported: boolean;
  cpu: number | null;
  memTotal: number;
  memUsed: number;
  diskTotal: number;
  diskUsed: number;
  load: number;
}

export type OcTarget =
  | { op: "debug"; context: string; node: string }
  | { op: "rsh"; context: string; namespace: string; pod: string; container: string };

export interface DockerTarget {
  container: string;
  name: string;
  image: string;
  /** Boşsa otomatik: bash, yoksa sh */
  shell: string;
  root: boolean;
}

export interface Container { id: string; name: string; image: string; state: string; status: string }

export interface Pod { name: string; phase: string; containers: string[] }

export interface SshConfigEntry {
  alias: string;
  address: string;
  port: number;
  user: string;
  identityFile: string;
  proxyJump: string;
}

export interface Settings {
  agentSocket: string;
  bwPath: string;
  /** v0.1 alanı, yalnızca eski kasadan okumak için */
  fontSize: number;
  autoLockMinutes: number;
  keepaliveSecs: number;
  ocPath: string;
  logDir: string;
  dockerPath: string;
  /** socks5://sunucu:port veya http://sunucu:port; boşsa doğrudan */
  proxy: string;
}

export interface AgentStatus {
  endpoint: { path: string; source: "custom" | "bitwarden" | "system" } | null;
  keys: { public: string; comment: string; algorithm: string; fingerprint: string }[];
  error: string | null;
}

export interface BwStatus {
  installed: boolean;
  status: "unauthenticated" | "locked" | "unlocked";
  serverUrl: string | null;
  userEmail: string | null;
  error: string | null;
}

export interface BwItem {
  id: string;
  name: string;
  username: string | null;
  kind: "login" | "sshKey";
}

export interface PromptField { label: string; echo: boolean }

export type SessionEvent =
  | { type: "status"; text: string }
  | { type: "connected" }
  | { type: "closed"; reason: string | null }
  | { type: "hostKey"; promptId: number; address: string; algorithm: string; fingerprint: string }
  | { type: "prompt"; promptId: number; title: string; fields: PromptField[] };

export type Target =
  | { kind: "local" }
  | { kind: "ssh"; host: Host }
  | { kind: "oc"; oc: OcTarget }
  | { kind: "docker"; docker: DockerTarget };

function channel<T>(onMessage: (v: T) => void): Channel<T> {
  const c = new Channel<T>();
  c.onmessage = onMessage;
  return c;
}

export const api = {
  setLanguage: (lang: string) => invoke<void>("language_set", { lang }),
  vaultStatus: () => invoke<{ exists: boolean; unlocked: boolean }>("vault_status"),
  vaultCreate: (password: string) => invoke<void>("vault_create", { password }),
  vaultUnlock: (password: string) => invoke<void>("vault_unlock", { password }),
  vaultLock: () => invoke<void>("vault_lock"),
  changePassword: (current: string, next: string) =>
    invoke<void>("vault_change_password", { current, next }),
  /** Kullanıcı dosya seçmekten vazgeçerse false / null döner. */
  exportBackup: (password: string) => invoke<boolean>("backup_export", { password }),
  importBackup: (password: string, replacePrefs: boolean) =>
    invoke<{ hosts: number; tunnels: number } | null>("backup_import", { password, replacePrefs }),

  hosts: () => invoke<Host[]>("hosts_list"),
  saveHost: (host: Host) => invoke<Host>("host_save", { host }),
  importHosts: (hosts: Host[]) => invoke<number>("hosts_import", { hosts }),
  sshConfig: () => invoke<{ entries: SshConfigEntry[]; skipped: number }>("ssh_config_read"),
  deleteHost: (id: string) => invoke<void>("host_delete", { id }),
  forgetKnownHost: (address: string, port: number) =>
    invoke<boolean>("known_host_forget", { address, port }),
  settings: () => invoke<Settings>("settings_get"),
  saveSettings: (settings: Settings) => invoke<void>("settings_save", { settings }),
  prefs: () => invoke<unknown>("prefs_get"),
  savePrefs: (prefs: unknown) => invoke<void>("prefs_save", { prefs }),

  tunnels: () => invoke<Tunnel[]>("tunnels_list"),
  saveTunnel: (tunnel: Tunnel) => invoke<void>("tunnel_save", { tunnel }),
  deleteTunnel: (id: string) => invoke<void>("tunnel_delete", { id }),
  openTunnel: (id: string, onEvent: (e: SessionEvent) => void) =>
    invoke<number>("tunnel_open", { id, events: channel(onEvent), data: channel(() => {}) }),

  sftpList: (id: number, path: string) =>
    invoke<{ path: string; entries: RemoteEntry[] }>("sftp_list", { id, path }),
  sftpCwd: (id: number) => invoke<string>("sftp_cwd", { id }),
  sftpMkdir: (id: number, path: string) => invoke<void>("sftp_mkdir", { id, path }),
  sftpRename: (id: number, from: string, to: string) => invoke<void>("sftp_rename", { id, from, to }),
  sftpDelete: (id: number, path: string) => invoke<void>("sftp_delete", { id, path }),
  sftpRead: (id: number, path: string) =>
    invoke<{ text: string; modified: number }>("sftp_read_text", { id, path }),
  sftpWrite: (id: number, path: string, text: string, modified: number) =>
    invoke<number>("sftp_write_text", { id, path, text, modified }),
  sftpDownload: (id: number, job: number, paths: string[], dest: string, on: (e: TransferEvent) => void) =>
    invoke<void>("sftp_download", { id, job, paths, dest, out: channel(on) }),
  sftpUpload: (id: number, job: number, locals: string[], dest: string, on: (e: TransferEvent) => void) =>
    invoke<void>("sftp_upload", { id, job, locals, dest, out: channel(on) }),
  cancelTransfer: (job: number) => invoke<void>("transfer_cancel", { job }),
  pickFolder: () => invoke<string | null>("pick_folder"),
  pickFiles: () => invoke<string[]>("pick_files"),
  pickSave: (name: string) => invoke<string | null>("pick_save", { name }),
  keyGenerate: (path: string, comment: string, passphrase: string) =>
    invoke<{ path: string; public: string }>("key_generate", { path, comment, passphrase }),
  keyReadPublic: (path: string) => invoke<string>("key_read_public", { path }),
  /** true: eklendi, false: zaten vardı */
  keyInstall: (id: number, publicKey: string) => invoke<boolean>("key_install", { id, public: publicKey }),
  serialPorts: () => invoke<string[]>("serial_ports"),
  diagLog: (level: "error" | "warn" | "info", message: string) => invoke<void>("diag_log", { level, message }),
  diagnostics: () => invoke<string>("diagnostics"),
  diagOpenFolder: () => invoke<void>("diag_open_folder"),

  startStats: (id: number, on: (s: Stats) => void) =>
    invoke<void>("stats_start", { id, out: channel(on) }),
  stopStats: (id: number) => invoke<void>("stats_stop", { id }),
  startRecording: (id: number, label: string) => invoke<string>("record_start", { id, label }),
  stopRecording: (id: number) => invoke<void>("record_stop", { id }),

  dockerList: (all: boolean) => invoke<{ engine: string; containers: Container[] }>("docker_list", { all }),
  ocContexts: () => invoke<{ current: string; all: string[] }>("oc_contexts"),
  ocNodes: (context: string) => invoke<string[]>("oc_nodes", { context }),
  ocNamespaces: (context: string) => invoke<string[]>("oc_namespaces", { context }),
  ocPods: (context: string, namespace: string) => invoke<Pod[]>("oc_pods", { context, namespace }),

  /** Anahtarları listeler. Kilitli Bitwarden'ı öne getirebilir; yalnızca kullanıcı isteyince çağır. */
  agentStatus: () => invoke<AgentStatus>("agent_status"),
  /** Yalnızca bağlantıyı denetler; Bitwarden'ı uyandırmaz. */
  agentProbe: () => invoke<AgentStatus>("agent_probe"),
  bwStatus: () => invoke<BwStatus>("bw_status"),
  bwLogin: (email: string, password: string, code: string | null) =>
    invoke<void>("bw_login", { email, password, code }),
  bwUnlock: (password: string) => invoke<void>("bw_unlock", { password }),
  bwLock: () => invoke<void>("bw_lock"),
  bwLogout: () => invoke<void>("bw_logout"),
  bwSync: () => invoke<void>("bw_sync"),
  bwSetServer: (url: string) => invoke<void>("bw_set_server", { url }),
  bwSearch: (query: string) => invoke<BwItem[]>("bw_search", { query }),

  open(
    target: Target,
    cols: number,
    rows: number,
    onEvent: (e: SessionEvent) => void,
    onData: (d: Uint8Array) => void,
  ): Promise<number> {
    const events = channel(onEvent);
    const data = channel<ArrayBuffer>((b) => onData(new Uint8Array(b)));
    return target.kind === "ssh"
      ? invoke("ssh_open", { hostId: target.host.id, cols, rows, events, data })
      : invoke("local_open", {
          oc: target.kind === "oc" ? target.oc : null,
          docker: target.kind === "docker" ? target.docker : null,
          cols, rows, events, data,
        });
  },
  write: (id: number, data: string) => invoke<void>("session_write", { id, data }),
  resize: (id: number, cols: number, rows: number) =>
    invoke<void>("session_resize", { id, cols, rows }),
  ack: (id: number, bytes: number) => invoke<void>("session_ack", { id, bytes }),
  close: (id: number) => invoke<void>("session_close", { id }),
  reply: (promptId: number, answers: string[] | null) =>
    invoke<void>("prompt_reply", { promptId, answers }),
};
