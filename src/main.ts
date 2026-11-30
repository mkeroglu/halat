import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-sans/latin-ext-400.css";
import "@fontsource/ibm-plex-sans/latin-ext-600.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/700.css";
import "@xterm/xterm/css/xterm.css";
import "./styles.css";

import { api, type Host, type Settings, type Target } from "./api";
import { bitwardenDialog, hostDialog, palette, settingsDialog } from "./dialogs";
import { busy, errorText, field, h, icon, iconButton, logo, toast } from "./dom";
import { isBrowserShortcut, matches } from "./input";
import { hostColor } from "./theme";
import { Workspace } from "./workspace";

const root = document.getElementById("app")!;
let hosts: Host[] = [];
let settings: Settings = { agentSocket: "", bwPath: "", fontSize: 14, autoLockMinutes: 30 };
let locked = true;
const collapsed = new Set<string>();

// ---- Ana ekran ----

const hostList = h("nav", { class: "host-list", "aria-label": "Sunucular" });
const searchInput = h("input", {
  type: "text",
  placeholder: "Sunucu ara",
  "aria-label": "Sunucu ara",
  spellcheck: "false",
  oninput: () => renderHosts(),
});
const agentChip = h("span", { class: "muted" });
const bwChip = h("span", { class: "muted" });
const broadcastBtn = iconButton("broadcast", "Tüm panellere yaz (Ctrl+Shift+B)", () => workspace.toggleBroadcast(), "broadcast-btn");
const splitRightBtn = iconButton("splitRight", "Sağa böl (Ctrl+Shift+D)", () => workspace.split("row"));
const splitDownBtn = iconButton("splitDown", "Aşağı böl (Ctrl+Shift+E)", () => workspace.split("col"));

const shortcutRow = (label: string, key: string) => h("div", {}, h("span", {}, label), h("kbd", {}, key));
const empty = h(
  "div",
  { class: "welcome" },
  logo(84),
  h("h1", {}, "Nereye bağlanıyoruz?"),
  h(
    "div",
    { class: "row" },
    h("button", { class: "btn primary", onclick: () => quickOpen() }, icon("search"), "Hızlı bağlan"),
    h("button", { class: "btn", onclick: () => editHost(null) }, icon("plus"), "Sunucu ekle"),
    h("button", { class: "btn", onclick: () => workspace.openTab({ kind: "local" }) }, icon("terminal"), "Yerel terminal"),
  ),
  h(
    "div",
    { class: "shortcuts" },
    shortcutRow("Hızlı bağlan", "Ctrl+Shift+P"),
    shortcutRow("Sağa / aşağı böl", "Ctrl+Shift+D / E"),
    shortcutRow("Paneller arasında geç", "Alt+Oklar"),
    shortcutRow("Tüm panellere yaz", "Ctrl+Shift+B"),
  ),
);

const workspace = new Workspace(
  {
    pick: (then) => palette(hosts, (t) => then(t), true),
    changed: () => {
      renderHosts();
      broadcastBtn.disabled = !workspace.canBroadcast();
      broadcastBtn.classList.toggle("on", workspace.broadcasting);
      broadcastBtn.setAttribute("aria-pressed", String(workspace.broadcasting));
      splitRightBtn.disabled = splitDownBtn.disabled = !workspace.hasTab;
    },
    shortcut: (e) => handleShortcut(e),
  },
  empty,
);

const shell = h(
  "div",
  { class: "shell" },
  h(
    "aside",
    { class: "sidebar" },
    h(
      "div",
      { class: "brand" },
      logo(26),
      h("strong", {}, "Halat"),
      iconButton("plus", "Sunucu ekle (Ctrl+Shift+N)", () => editHost(null)),
    ),
    h("div", { class: "search" }, icon("search"), searchInput),
    hostList,
    h(
      "div",
      { class: "sidebar-foot" },
      h(
        "button",
        { class: "bw-status", title: "Bitwarden durumu", onclick: () => openBitwarden() },
        icon("shield"),
        h("span", {}, h("strong", {}, "Bitwarden"), agentChip, bwChip),
      ),
      iconButton("settings", "Ayarlar", () => openSettings()),
      iconButton("lock", "Kasayı kilitle (Ctrl+Shift+L)", () => void lockVault()),
    ),
  ),
  h(
    "div",
    { class: "main" },
    h(
      "div",
      { class: "topbar" },
      iconButton("sidebar", "Kenar çubuğu (Ctrl+Shift+S)", () => toggleSidebar()),
      workspace.tabbar,
      iconButton("plus", "Yeni sekme (Ctrl+Shift+P)", () => quickOpen()),
      h("div", { class: "spacer" }),
      broadcastBtn,
      splitRightBtn,
      splitDownBtn,
    ),
    workspace.el,
  ),
);
const lockScreen = h("div", { class: "lock-screen" });

function toggleSidebar() {
  shell.classList.toggle("no-sidebar");
}

function renderHosts() {
  const q = searchInput.value;
  const live = workspace.live();
  const groups = new Map<string, Host[]>();
  for (const host of hosts) {
    if (!matches(q, [host.name, host.address, host.user, host.group, ...host.tags])) continue;
    const list = groups.get(host.group) ?? [];
    list.push(host);
    groups.set(host.group, list);
  }
  const names = [...groups.keys()].sort((a, b) => (a ? (b ? a.localeCompare(b, "tr") : -1) : 1));
  hostList.replaceChildren(
    ...names.map((name) => {
      const list = groups.get(name)!.sort((a, b) => a.name.localeCompare(b.name, "tr", { numeric: true }));
      const closed = collapsed.has(name) && !q;
      return h(
        "section",
        {},
        h(
          "button",
          {
            class: "group-head",
            "aria-expanded": String(!closed),
            onclick: () => {
              if (!collapsed.delete(name)) collapsed.add(name);
              renderHosts();
            },
          },
          icon("chevron"),
          h("span", {}, name || (names.length > 1 ? "Grupsuz" : "Sunucular")),
          h("span", { class: "count" }, String(list.length)),
        ),
        ...(closed ? [] : list.map((host) => hostRow(host, live.get(host.id) ?? 0))),
      );
    }),
  );
  if (!names.length) {
    hostList.append(h("p", { class: "empty-note" }, hosts.length ? "Eşleşen sunucu yok." : "Henüz sunucu yok. Yukarıdaki + ile ekle."));
  }
}

function hostRow(host: Host, live: number) {
  const row = h(
    "div",
    { class: `host ${live ? "live" : ""}` },
    h(
      "button",
      {
        class: "host-main",
        title: `${host.user}@${host.address}:${host.port}\nTıkla: yeni sekme. Ctrl+tık: sağa böl.`,
        onclick: (e: MouseEvent) => {
          const target: Target = { kind: "ssh", host };
          if (e.ctrlKey || e.metaKey) workspace.openSplit(target, "row");
          else workspace.openTab(target);
        },
      },
      h("span", { class: "dot" }),
      h(
        "span",
        { class: "host-text" },
        h("strong", {}, host.name),
        h("small", {}, host.user ? `${host.user}@${host.address}` : host.address),
        host.tags.length > 0 && h("span", { class: "tags" }, ...host.tags.map((t) => h("span", { class: "chip" }, t))),
      ),
      live > 0 && h("span", { class: "count live" }, String(live)),
    ),
    iconButton("edit", `${host.name} sunucusunu düzenle`, () => editHost(host)),
  );
  row.style.setProperty("--host", hostColor(host.color));
  return row;
}

function quickOpen() {
  palette(hosts, (t, where) => (where === "tab" ? workspace.openTab(t) : workspace.openSplit(t, where)));
}

function editHost(host: Host | null) {
  const groups = [...new Set(hosts.map((x) => x.group).filter(Boolean))];
  hostDialog(host, groups, () => void reload());
}

function openSettings() {
  settingsDialog(settings, (s) => {
    applySettings(s);
    void refreshBitwarden();
  });
}

function openBitwarden() {
  bitwardenDialog(() => void refreshBitwarden());
}

async function reload() {
  try {
    hosts = await api.hosts();
    renderHosts();
  } catch (e) {
    toast(errorText(e), "error");
  }
}

function applySettings(s: Settings) {
  settings = s;
  workspace.setFontSize(s.fontSize);
  touch();
}

async function refreshBitwarden() {
  if (locked) return;
  agentChip.textContent = "Agent: bakılıyor";
  bwChip.textContent = "";
  const agent = api.agentStatus().then(
    (s) => (agentChip.textContent = s.error ? "Agent: bağlı değil" : `Agent: ${s.keys.length} anahtar`),
    () => (agentChip.textContent = "Agent: bağlı değil"),
  );
  const cli = api.bwStatus().then(
    (s) => {
      const label = { unauthenticated: "giriş yapılmadı", locked: "kilitli", unlocked: "açık" }[s.status];
      bwChip.textContent = `CLI: ${s.installed ? label : "kurulu değil"}`;
    },
    () => (bwChip.textContent = ""),
  );
  await Promise.all([agent, cli]);
}

// ---- Kısayollar ----

function handleShortcut(e: KeyboardEvent): boolean {
  if (locked || e.type !== "keydown" || document.querySelector(".backdrop")) return false;
  const run = (fn: () => void) => {
    e.preventDefault();
    e.stopPropagation();
    fn();
    return true;
  };
  if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
    switch (e.key) {
      case "ArrowLeft": return run(() => workspace.move("left"));
      case "ArrowRight": return run(() => workspace.move("right"));
      case "ArrowUp": return run(() => workspace.move("up"));
      case "ArrowDown": return run(() => workspace.move("down"));
    }
  }
  if (!e.ctrlKey || e.altKey || e.metaKey) return false;
  if (e.key === "Tab") return run(() => workspace.cycle(e.shiftKey ? -1 : 1));
  if (!e.shiftKey) return false;
  switch (e.code) {
    case "KeyP": return run(quickOpen);
    case "KeyN": return run(() => editHost(null));
    case "KeyT": return run(() => workspace.openTab({ kind: "local" }));
    case "KeyD": return run(() => workspace.split("row"));
    case "KeyE": return run(() => workspace.split("col"));
    case "KeyW": return run(() => workspace.closePane());
    case "KeyZ": return run(() => workspace.toggleZoom());
    case "KeyB": return run(() => workspace.toggleBroadcast());
    case "KeyS": return run(toggleSidebar);
    case "KeyL": return run(() => void lockVault());
  }
  return false;
}
window.addEventListener("keydown", (e) => {
  if (!e.defaultPrevented && !handleShortcut(e) && isBrowserShortcut(e)) e.preventDefault();
});
// WebView2'nin sağ tık menüsünde "Yenile" var; yenileme açık panelleri siler. Metin alanlarında menü kalır.
window.addEventListener("contextmenu", (e) => {
  if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
});

// ---- Kilit ----

let idleTimer = 0;
function touch() {
  clearTimeout(idleTimer);
  if (!locked && settings.autoLockMinutes > 0) {
    idleTimer = window.setTimeout(() => void lockVault(), settings.autoLockMinutes * 60_000);
  }
}
for (const ev of ["keydown", "mousedown", "wheel"]) window.addEventListener(ev, touch, { capture: true, passive: true });

async function lockVault() {
  // Önce ekranı kapat; arka uç yanıtı gecikse bile içerik görünmesin.
  locked = true;
  clearTimeout(idleTimer);
  document.querySelectorAll(".backdrop").forEach((b) => b.remove());
  hosts = [];
  renderHosts();
  shell.inert = true;
  shell.classList.add("hidden");
  try {
    await api.vaultLock();
  } catch (e) {
    toast(errorText(e), "error");
  }
  await showLock();
}

async function showLock() {
  const { exists } = await api.vaultStatus();
  const error = h("p", { class: "form-error", role: "alert" });
  const pw = h("input", { type: "password", autocomplete: "off", required: true });
  const again = h("input", { type: "password", autocomplete: "off", required: !exists });
  const go = h("button", { class: "btn primary block", type: "submit" }, exists ? "Kilidi aç" : "Kasayı oluştur");
  lockScreen.replaceChildren(
    h(
      "form",
      {
        class: "lock-card",
        onsubmit: (e: Event) => {
          e.preventDefault();
          void busy(
            go,
            async () => {
              if (!exists && pw.value !== again.value) throw "Parolalar aynı değil";
              await (exists ? api.vaultUnlock(pw.value) : api.vaultCreate(pw.value));
              pw.value = again.value = "";
              await enter();
            },
            (m) => {
              error.textContent = m;
              pw.select();
            },
          );
        },
      },
      logo(72),
      h("h1", {}, exists ? "Tekrar hoş geldin" : "Kasanı oluştur"),
      h(
        "p",
        { class: "muted" },
        exists
          ? "Sunucularını görmek için ana parolanı gir."
          : "Sunucu listen bu parolayla şifrelenir. Parolayı unutursan kurtarma yolu yok.",
      ),
      field("Ana parola", pw, exists ? undefined : "En az 10 karakter"),
      !exists && field("Ana parola (tekrar)", again),
      error,
      go,
    ),
  );
  root.append(lockScreen);
  pw.focus();
}

async function enter() {
  locked = false;
  applySettings(await api.settings());
  await reload();
  lockScreen.remove();
  shell.inert = false;
  shell.classList.remove("hidden");
  workspace.focus();
  void refreshBitwarden();
}

async function boot() {
  // Terminal hücre ölçümü için font önceden hazır olmalı.
  await Promise.all(["400", "700"].map((w) => document.fonts.load(`${w} 14px "JetBrains Mono"`, "Ağ")));
  shell.inert = true;
  shell.classList.add("hidden");
  root.append(shell);
  workspace.setFontSize(settings.fontSize);
  broadcastBtn.disabled = splitRightBtn.disabled = splitDownBtn.disabled = true;
  // Webview yenilense bile kasa yalnızca parola ile açılır.
  const { unlocked } = await api.vaultStatus();
  if (unlocked) await api.vaultLock();
  await showLock();
}

boot().catch((e) => {
  root.textContent = errorText(e);
});
