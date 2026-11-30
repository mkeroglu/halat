// Rust komutlarının tipli karşılıkları. Sırlar bu katmandan geriye dönmez.
import { Channel, invoke } from "@tauri-apps/api/core";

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
}

export interface Settings {
  agentSocket: string;
  bwPath: string;
  fontSize: number;
  autoLockMinutes: number;
}

export interface AgentStatus {
  endpoint: { path: string; source: "custom" | "bitwarden" | "system" } | null;
  keys: { comment: string; algorithm: string; fingerprint: string }[];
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

export type Target = { kind: "local" } | { kind: "ssh"; host: Host };

export const api = {
  vaultStatus: () => invoke<{ exists: boolean; unlocked: boolean }>("vault_status"),
  vaultCreate: (password: string) => invoke<void>("vault_create", { password }),
  vaultUnlock: (password: string) => invoke<void>("vault_unlock", { password }),
  vaultLock: () => invoke<void>("vault_lock"),

  hosts: () => invoke<Host[]>("hosts_list"),
  saveHost: (host: Host) => invoke<Host>("host_save", { host }),
  deleteHost: (id: string) => invoke<void>("host_delete", { id }),
  forgetKnownHost: (address: string, port: number) =>
    invoke<boolean>("known_host_forget", { address, port }),
  settings: () => invoke<Settings>("settings_get"),
  saveSettings: (settings: Settings) => invoke<void>("settings_save", { settings }),

  agentStatus: () => invoke<AgentStatus>("agent_status"),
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
    const events = new Channel<SessionEvent>();
    events.onmessage = onEvent;
    const data = new Channel<ArrayBuffer>();
    data.onmessage = (b) => onData(new Uint8Array(b));
    return target.kind === "ssh"
      ? invoke("ssh_open", { hostId: target.host.id, cols, rows, events, data })
      : invoke("local_open", { cols, rows, events, data });
  },
  write: (id: number, data: string) => invoke<void>("session_write", { id, data }),
  resize: (id: number, cols: number, rows: number) =>
    invoke<void>("session_resize", { id, cols, rows }),
  ack: (id: number, bytes: number) => invoke<void>("session_ack", { id, bytes }),
  close: (id: number) => invoke<void>("session_close", { id }),
  reply: (promptId: number, answers: string[] | null) =>
    invoke<void>("prompt_reply", { promptId, answers }),
};
