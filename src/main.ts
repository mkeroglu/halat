import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-sans/latin-ext-400.css";
import "@fontsource/ibm-plex-sans/latin-ext-600.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/700.css";
import "@xterm/xterm/css/xterm.css";
import "./styles.css";

import { api, type Host, type Settings, type Target } from "./api";
import { bitwardenDialog, groupDialog, hostDialog, palette, sshConfigDialog, type Extra } from "./dialogs";
import { dockerDialog } from "./docker";
import { HomeView } from "./home";
import {
  ask, askText, busy, closeModals, errorText, field, h, icon, iconButton, logo, menuUnder, segments, toast, type MenuItem,
} from "./dom";
import { FilesPanel } from "./files";
import { L, lang, saveLang, type Lang } from "./i18n";
import { isBrowserShortcut, matches } from "./input";
import { actionFor, keysFor, pretty, type Action } from "./keys";
import { openshiftDialog } from "./openshift";
import { FONT_MAX, FONT_MIN, normalize, type Prefs } from "./prefs";
import { settingsDialog } from "./settings";
import { SnippetsPanel } from "./snippets";
import { applyUiTheme, hostColor, onThemeChange } from "./theme";
import { applyFrame, confirmClose, dragRegion, windowControls } from "./titlebar";
import { TunnelsPanel } from "./tunnels";
import { Workspace } from "./workspace";

const root = document.getElementById("app")!;
const WINDOWS = navigator.userAgent.includes("Windows");
let hosts: Host[] = [];
let settings: Settings = {
  agentSocket: "", bwPath: "", fontSize: 14, autoLockMinutes: 30, keepaliveSecs: 30, ocPath: "", logDir: "", dockerPath: "",
};
let prefs: Prefs = normalize(null, 14, WINDOWS);
let locked = true;
const collapsed = new Set<string>();

async function changePrefs(change: (p: Prefs) => void) {
  const next = structuredClone(prefs);
  change(next);
  const clean = normalize(next, settings.fontSize, WINDOWS);
  await api.savePrefs(clean);
  prefs = clean;
  workspace.applyPrefs();
}

const report = (e: unknown) => toast(errorText(e), "error");
// Beklenmeyen hatalar sessizce kaybolmasın.
window.addEventListener("error", (e) => e.error && report(e.error));
window.addEventListener("unhandledrejection", (e) => report(e.reason));
const tip = (label: string, a: Action) => `${label} (${pretty(keysFor(a, prefs.shortcuts))})`;

// ---- Ana ekran ----

const hostList = h("nav", { class: "host-list", "aria-label": L("Sunucular", "Hosts") });
const searchInput = h("input", {
  type: "text",
  placeholder: L("Sunucu ara", "Search hosts"),
  "aria-label": L("Sunucu ara", "Search hosts"),
  spellcheck: "false",
  oninput: () => renderHosts(),
});
const agentChip = h("span", { class: "muted" });
const bwChip = h("span", { class: "muted" });

const buttons: [HTMLButtonElement, string, Action][] = [];
const actionButton = (name: Parameters<typeof iconButton>[0], label: string, a: Action, cls = "") => {
  const b = iconButton(name, label, () => runAction(a), cls);
  buttons.push([b, label, a]);
  return b;
};
const broadcastBtn = actionButton("broadcast", L("Tüm panellere yaz", "Type in all panes"), "broadcast", "broadcast-btn");
const splitRightBtn = actionButton("splitRight", L("Sağa böl", "Split right"), "splitRight");
const splitDownBtn = actionButton("splitDown", L("Aşağı böl", "Split down"), "splitDown");
const toolsBtn = actionButton("tools", L("Dosyalar, snippet'ler ve tüneller", "Files, snippets and tunnels"), "tools");

const shortcuts = h("div", { class: "shortcuts" });
const empty = h(
  "div",
  { class: "welcome" },
  logo(84),
  h("h1", {}, L("Nereye bağlanıyoruz?", "Where to?")),
  h(
    "div",
    { class: "row" },
    h("button", { class: "btn primary", onclick: () => quickOpen() }, icon("search"), L("Hızlı bağlan", "Quick connect")),
    h("button", { class: "btn", onclick: () => editHost(null) }, icon("plus"), L("Sunucu ekle", "Add host")),
    h("button", { class: "btn", onclick: () => workspace.openTab({ kind: "local" }) }, icon("terminal"), L("Yerel terminal", "Local terminal")),
  ),
  shortcuts,
);

const workspace = new Workspace(
  {
    prefs: () => prefs,
    pick: (then) => palette(hosts, (t) => then(t), null),
    action: (a) => runAction(a),
    changed: () => onWorkspaceChanged(),
    selected: () => {
      homeOpen = false;
      updateHome();
    },
    shortcut: (e) => handleShortcut(e),
  },
  empty,
);

// ---- Araç paneli ----

type Tool = "files" | "snippets" | "tunnels";
const files = new FilesPanel();
const tunnels = new TunnelsPanel(() => hosts);
const snippets = new SnippetsPanel({
  prefs: () => prefs,
  save: changePrefs,
  active: () => workspace.activePane,
  connected: () => workspace.connectedPanes,
});
const toolBody = h("div", { class: "tools-body" });
let tool: Tool = "files";
const TOOLS: [Tool, string][] = [
  ["files", L("Dosyalar", "Files")],
  ["snippets", L("Snippet'ler", "Snippets")],
  ["tunnels", L("Tüneller", "Tunnels")],
];
const toolViews = { files: files.el, snippets: snippets.el, tunnels: tunnels.el };
const showTool = (t: Tool) => {
  tool = t;
  toolBody.replaceChildren(toolViews[t]);
  if (t === "files") files.refresh();
  if (t === "snippets") snippets.draw();
};
const toolTabs = h("div");
const drawToolTabs = () => toolTabs.replaceChildren(segments(L("Araçlar", "Tools"), TOOLS, tool, showTool));
const toolsPanel = h("aside", { class: "tools", hidden: true }, toolTabs, toolBody);
showTool(tool);
drawToolTabs();

/** Araç panelini belirli sekmesiyle açar; aynı sekme açıksa kapatır. */
function openTool(t: Tool) {
  if (!toolsPanel.hidden && tool === t) return toggleTools();
  showTool(t);
  drawToolTabs();
  if (toolsPanel.hidden) toggleTools();
  drawRail();
}

function toggleTools() {
  toolsPanel.hidden = !toolsPanel.hidden;
  shell.classList.toggle("with-tools", !toolsPanel.hidden);
  toolsBtn.classList.toggle("on", !toolsPanel.hidden);
  toolsBtn.setAttribute("aria-pressed", String(!toolsPanel.hidden));
  if (toolsPanel.hidden) workspace.focus();
  else showTool(tool);
  drawRail();
}

// ---- Kart görünümü: simge çubuğu ve sunucu sayfası ----

let homeOpen = false;
const cards = () => prefs.layout === "cards";
const home = new HomeView({
  hosts: () => hosts,
  live: () => workspace.live(),
  connect: (host) => workspace.openTab({ kind: "ssh", host }),
  menu: (host) => hostMenu(host),
  newHost: () => editHost(null),
  importConfig: () => void sshConfigDialog(hosts, () => void reload()),
  quick: [
    { name: L("Yerel terminal", "Local terminal"), hint: L("Bu bilgisayar", "This computer"), icon: "terminal", run: () => workspace.openTab({ kind: "local" }) },
    { name: "OpenShift", hint: "oc debug / oc rsh", icon: "cluster", run: () => openOpenshift() },
    { name: "Docker", hint: L("Container kabuğu", "Container shell"), icon: "container", run: () => openDocker() },
  ],
});
workspace.overlay.append(home.el);

/** Sunucu sayfası: kart görünümünde sekme yokken ya da Sunucular seçiliyken görünür. */
function updateHome() {
  const show = cards() && (homeOpen || !workspace.hasTab);
  if (show && workspace.overlay.hidden) home.draw();
  workspace.overlay.hidden = !show;
  homeTab.classList.toggle("active", show);
  homeTab.setAttribute("aria-selected", String(show));
  drawRail();
}

function showHome() {
  homeOpen = true;
  updateHome();
  home.focusSearch();
}

const homeTab = h(
  "button",
  { class: "tab home-tab", role: "tab", type: "button", onclick: () => showHome() },
  icon("grid"),
  h("span", { class: "tab-title" }, L("Sunucular", "Hosts")),
);

const rail = h("nav", { class: "rail", "aria-label": L("Gezinti", "Navigation") });
function drawRail() {
  const homeShown = !workspace.overlay.hidden;
  const item = (name: Parameters<typeof icon>[0], label: string, run: () => void, active = false) =>
    iconButton(name, label, run, active ? "on" : "");
  const toolOn = (t: Tool) => !toolsPanel.hidden && tool === t;
  rail.replaceChildren(
    h("div", { class: "rail-logo" }, logo(28)),
    item("grid", L("Sunucular", "Hosts"), () => showHome(), homeShown),
    item("files", L("Dosyalar", "Files"), () => openTool("files"), toolOn("files")),
    item("snippet", L("Snippet'ler", "Snippets"), () => openTool("snippets"), toolOn("snippets")),
    item("tunnel", L("Tüneller", "Tunnels"), () => openTool("tunnels"), toolOn("tunnels")),
    item("cluster", "OpenShift", () => openOpenshift()),
    item("container", "Docker", () => openDocker()),
    h("div", { class: "spacer" }),
    item("shield", "Bitwarden", () => openBitwarden()),
    item("settings", L("Ayarlar", "Settings"), () => openSettings()),
    item("lock", L("Kasayı kilitle", "Lock vault"), () => void lockVault()),
  );
}

function applyLayout() {
  shell.classList.toggle("cards", cards());
  homeTab.hidden = !cards();
  updateHome();
}

const shell = h(
  "div",
  { class: "shell" },
  h(
    "aside",
    { class: "sidebar" },
    dragRegion(h(
      "div",
      { class: "brand" },
      logo(26),
      h("strong", {}, "Halat"),
      iconButton("plus", L("Ekle", "Add"), (e) =>
        menuUnder(e, [
          { label: L("Yeni sunucu", "New host"), icon: "plus", run: () => editHost(null) },
          { label: L("~/.ssh/config içe aktar", "Import ~/.ssh/config"), icon: "file", run: () => void sshConfigDialog(hosts, () => void reload()) },
        ])),
    )),
    h("div", { class: "search" }, icon("search"), searchInput),
    hostList,
    h(
      "div",
      { class: "sidebar-foot" },
      h(
        "button",
        { class: "bw-status", title: L("Bitwarden durumu", "Bitwarden status"), onclick: () => openBitwarden() },
        icon("shield"),
        h("span", {}, h("strong", {}, "Bitwarden"), agentChip, bwChip),
      ),
      iconButton("settings", L("Ayarlar", "Settings"), () => openSettings()),
      actionButton("lock", L("Kasayı kilitle", "Lock vault"), "lock"),
    ),
  ),
  rail,
  h(
    "div",
    { class: "main" },
    dragRegion(h(
      "div",
      { class: "topbar" },
      actionButton("sidebar", L("Sunucu listesi", "Host list"), "sidebar", "classic-only"),
      homeTab,
      dragRegion(workspace.tabbar),
      actionButton("plus", L("Yeni sekme", "New tab"), "palette"),
      dragRegion(h("div", { class: "spacer" })),
      iconButton("cluster", L("OpenShift: oc debug ve oc rsh", "OpenShift: oc debug and oc rsh"), () => openOpenshift(), "classic-only"),
      iconButton("container", L("Docker container'ları", "Docker containers"), () => openDocker(), "classic-only"),
      iconButton("layout", L("Kayıtlı düzenler", "Saved layouts"), (e) => menuUnder(e, layoutMenu())),
      broadcastBtn,
      splitRightBtn,
      splitDownBtn,
      toolsBtn,
      windowControls(),
    )),
    workspace.el,
  ),
  toolsPanel,
);
const lockScreen = h("div", { class: "lock-screen" });

function onWorkspaceChanged() {
  renderHosts();
  if (!workspace.overlay.hidden) home.draw();
  updateHome();
  broadcastBtn.disabled = !workspace.canBroadcast();
  broadcastBtn.classList.toggle("on", workspace.broadcasting);
  broadcastBtn.setAttribute("aria-pressed", String(workspace.broadcasting));
  splitRightBtn.disabled = splitDownBtn.disabled = !workspace.hasTab;
  files.setPane(workspace.activePane);
}

/** Kısayollar değişince ipuçları ve karşılama ekranı güncellenir. */
function drawShortcutHints() {
  for (const [b, label, a] of buttons) b.title = tip(label, a);
  const key = (a: Action) => pretty(keysFor(a, prefs.shortcuts));
  const row = (label: string, keys: string) => h("div", {}, h("span", {}, label), h("kbd", {}, keys));
  shortcuts.replaceChildren(
    row(L("Hızlı bağlan", "Quick connect"), key("palette")),
    row(L("Sağa böl", "Split right"), key("splitRight")),
    row(L("Aşağı böl", "Split down"), key("splitDown")),
    row(L("Tüm panellere yaz", "Type in all panes"), key("broadcast")),
    row(L("Dosyalar ve tüneller", "Files and tunnels"), key("tools")),
  );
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
  const names = [...groups.keys()].sort((a, b) => (a ? (b ? a.localeCompare(b, lang) : -1) : 1));
  hostList.replaceChildren(
    ...names.map((name) => {
      const list = groups.get(name)!.sort((a, b) => a.name.localeCompare(b.name, lang, { numeric: true }));
      const closed = collapsed.has(name) && !q;
      const title = name || (names.length > 1 ? L("Grupsuz", "No group") : L("Sunucular", "Hosts"));
      return h(
        "section",
        {},
        h(
          "div",
          { class: "group-row" },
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
            h("span", {}, title),
            h("span", { class: "count" }, String(list.length)),
          ),
          name && iconButton("settings", L(`${name} grup ayarları`, `${name} group settings`), () => editGroup(name)),
        ),
        ...(closed ? [] : list.map((host) => hostRow(host, live.get(host.id) ?? 0))),
      );
    }),
  );
  if (!names.length) {
    hostList.append(h("p", { class: "empty-note" }, hosts.length
      ? L("Eşleşen sunucu yok.", "No matching hosts.")
      : L("Henüz sunucu yok. Yukarıdaki + ile ekle.", "No hosts yet. Add one with the + above.")));
  }
}

function hostRow(host: Host, live: number) {
  const target: Target = { kind: "ssh", host };
  const row = h(
    "div",
    { class: `host ${live ? "live" : ""}` },
    h(
      "button",
      {
        class: "host-main",
        title: `${host.user}@${host.address}:${host.port}\n${L("Tıkla: yeni sekme. Ctrl+tık: sağa böl.", "Click: new tab. Ctrl+click: split right.")}`,
        onclick: (e: MouseEvent) => {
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
    iconButton("more", L(`${host.name} işlemleri`, `${host.name} actions`), (e) => menuUnder(e, hostMenu(host))),
  );
  row.style.setProperty("--host", hostColor(host.color));
  return row;
}

function hostMenu(host: Host): MenuItem[] {
  const target: Target = { kind: "ssh", host };
  const split = workspace.hasTab;
  return [
    { label: L("Yeni sekmede aç", "Open in new tab"), icon: "terminal", run: () => workspace.openTab(target) },
    { label: L("Sağa böl", "Split right"), icon: "splitRight", disabled: !split, run: () => workspace.openSplit(target, "row") },
    { label: L("Aşağı böl", "Split down"), icon: "splitDown", disabled: !split, run: () => workspace.openSplit(target, "col") },
    "separator",
    { label: L("Düzenle", "Edit"), icon: "edit", run: () => editHost(host) },
    {
      label: L("Çoğalt", "Duplicate"),
      run: () => editHost({ ...structuredClone(host), id: "", name: `${host.name} (${L("kopya", "copy")})` }),
    },
  ];
}

function quickOpen() {
  const extras: Extra[] = [
    ...prefs.layouts.map((l): Extra => ({
      name: l.name, hint: L("düzen", "layout"), icon: "layout", run: () => workspace.restore(l, hosts),
    })),
    { name: "OpenShift", hint: "oc debug / oc rsh", icon: "cluster", run: () => openOpenshift() },
    { name: "Docker", hint: L("container kabuğu", "container shell"), icon: "container", run: () => openDocker() },
  ];
  palette(hosts, (t, where) => (where === "tab" ? workspace.openTab(t) : workspace.openSplit(t, where)), extras);
}

function openOpenshift() {
  openshiftDialog((t) => workspace.openTab(t));
}

function openDocker() {
  dockerDialog((t) => workspace.openTab(t));
}

function layoutMenu(): MenuItem[] {
  const save = async () => {
    const tabs = workspace.snapshot();
    if (!tabs.length) return;
    const name = await askText(L("Düzeni kaydet", "Save layout"), L("Ad", "Name"));
    if (!name) return;
    // Aynı adla kaydetmek var olanı günceller.
    const id = prefs.layouts.find((l) => l.name === name)?.id ?? crypto.randomUUID();
    await changePrefs((p) => (p.layouts = [...p.layouts.filter((l) => l.id !== id), { id, name, tabs }]));
    toast(L("Düzen kaydedildi", "Layout saved"));
  };
  const remove = async (id: string, name: string) => {
    if (await ask(L("Düzen silinsin mi?", "Delete this layout?"), name, L("Sil", "Delete"), undefined, true)) {
      await changePrefs((p) => (p.layouts = p.layouts.filter((l) => l.id !== id)));
    }
  };
  const items: MenuItem[] = [
    {
      label: L("Açık sekmeleri kaydet", "Save open tabs"),
      icon: "plus",
      disabled: !workspace.snapshot().length,
      run: () => void save().catch(report),
    },
  ];
  if (prefs.layouts.length) {
    items.push("separator");
    for (const l of prefs.layouts) items.push({ label: l.name, icon: "layout", run: () => workspace.restore(l, hosts) });
    items.push("separator");
    for (const l of prefs.layouts) {
      items.push({ label: `${L("Sil", "Delete")}: ${l.name}`, icon: "trash", danger: true, run: () => void remove(l.id, l.name).catch(report) });
    }
  }
  return items;
}

function editHost(host: Host | null) {
  hostDialog(host, hosts, prefs, () => void reload());
}

function editGroup(name: string) {
  groupDialog(name, prefs, (o) =>
    changePrefs((p) => {
      if (Object.keys(o).length) p.groups[name] = o;
      else delete p.groups[name];
    }),
  );
}

function openSettings() {
  settingsDialog({
    settings,
    prefs,
    save: async (nextSettings, nextPrefs) => {
      await api.saveSettings(nextSettings);
      settings = nextSettings;
      await changePrefs((p) => Object.assign(p, nextPrefs));
      drawShortcutHints();
      applyLayout();
      void applyFrame();
      touch();
      void refreshBitwarden();
      // Odak ayarlar düğmesinde kalırsa yazılan boşluk pencereyi yeniden açar.
      setTimeout(() => workspace.focus(), 0);
    },
    reload: loadAll,
    hasSessions: () => workspace.hasSessions() || tunnels.activeCount() > 0,
  });
}

function openBitwarden() {
  bitwardenDialog(() => void refreshBitwarden());
}

async function reload() {
  try {
    hosts = await api.hosts();
    renderHosts();
    if (!workspace.overlay.hidden) home.draw();
    workspace.updateHosts(hosts);
    await tunnels.reload();
  } catch (e) {
    report(e);
  }
}

async function loadAll() {
  settings = await api.settings();
  prefs = normalize(await api.prefs(), settings.fontSize, WINDOWS);
  drawShortcutHints();
  applyLayout();
  await reload();
  snippets.draw();
  touch();
}

async function refreshBitwarden() {
  if (locked) return;
  const offline = L("Agent: bağlı değil", "Agent: not connected");
  agentChip.textContent = L("Agent: bakılıyor", "Agent: checking");
  bwChip.textContent = "";
  // Anahtar sayısı için agent'a sorulmaz: kilitli Bitwarden kendi penceresini öne getirirdi.
  const agent = api.agentProbe().then(
    (s) => (agentChip.textContent = s.error ? offline : L("Agent: bağlı", "Agent: connected")),
    () => (agentChip.textContent = offline),
  );
  const cli = api.bwStatus().then(
    (s) => {
      const label = {
        unauthenticated: L("giriş yapılmadı", "logged out"),
        locked: L("kilitli", "locked"),
        unlocked: L("açık", "unlocked"),
      }[s.status];
      bwChip.textContent = `CLI: ${s.installed ? label : L("kurulu değil", "not installed")}`;
    },
    () => (bwChip.textContent = ""),
  );
  await Promise.all([agent, cli]);
}

// ---- Kısayollar ----

function changeFont(step: number) {
  const size = Math.min(FONT_MAX, Math.max(FONT_MIN, prefs.appearance.fontSize + step));
  if (size !== prefs.appearance.fontSize) changePrefs((p) => (p.appearance.fontSize = size)).catch(report);
}

function runAction(a: Action) {
  const pane = workspace.activePane;
  switch (a) {
    case "palette": return quickOpen();
    case "newHost": return editHost(null);
    case "localTerminal": return workspace.openTab({ kind: "local" });
    case "splitRight": return workspace.split("row");
    case "splitDown": return workspace.split("col");
    case "closePane": return void workspace.closePane();
    case "zoom": return workspace.toggleZoom();
    case "broadcast": return void workspace.toggleBroadcast();
    case "focusLeft": return workspace.move("left");
    case "focusRight": return workspace.move("right");
    case "focusUp": return workspace.move("up");
    case "focusDown": return workspace.move("down");
    case "nextTab": return workspace.cycle(1);
    case "prevTab": return workspace.cycle(-1);
    case "copy": return void pane?.copy(false);
    case "paste": return void pane?.paste();
    case "find": return pane?.openSearch();
    case "fontBigger": return changeFont(1);
    case "fontSmaller": return changeFont(-1);
    case "tools": return toggleTools();
    case "sidebar": return cards() ? showHome() : void shell.classList.toggle("no-sidebar");
    case "lock": return void lockVault();
  }
}

function handleShortcut(e: KeyboardEvent): boolean {
  if (locked || e.type !== "keydown" || document.querySelector(".backdrop, .menu")) return false;
  const action = actionFor(e, prefs.shortcuts);
  if (!action) return false;
  // Metin alanlarında kopyala/yapıştır alanın kendisine aittir.
  const inField = e.target instanceof HTMLInputElement;
  if (inField && (action === "copy" || action === "paste")) return false;
  e.preventDefault();
  e.stopPropagation();
  runAction(action);
  return true;
}
window.addEventListener("keydown", (e) => {
  if (!e.defaultPrevented && !handleShortcut(e) && isBrowserShortcut(e)) e.preventDefault();
});
// WebView2'nin sağ tık menüsünde "Yenile" var; yenileme açık panelleri siler. Metin alanlarında menü kalır.
window.addEventListener("contextmenu", (e) => {
  if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) e.preventDefault();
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
  if (locked) return;
  // Önce ekranı kapat; arka uç yanıtı gecikse bile içerik görünmesin.
  locked = true;
  clearTimeout(idleTimer);
  files.discardEditor();
  closeModals();
  hosts = [];
  renderHosts();
  tunnels.clear();
  shell.inert = true;
  shell.classList.add("hidden");
  try {
    await api.vaultLock();
  } catch (e) {
    report(e);
  }
  await showLock();
}

async function showLock() {
  const { exists } = await api.vaultStatus();
  const error = h("p", { class: "form-error", role: "alert" });
  const pw = h("input", { type: "password", autocomplete: "off", required: true });
  const again = h("input", { type: "password", autocomplete: "off", required: !exists });
  const go = h("button", { class: "btn primary block", type: "submit" },
    exists ? L("Kilidi aç", "Unlock") : L("Kasayı oluştur", "Create vault"));
  // İlk açılışta dil seçilebilir; açık oturum varken yenileme panelleri siler.
  const language = !workspace.hasSessions() && tunnels.activeCount() === 0 &&
    h("div", { class: "lock-lang" }, segments<Lang>("Language", [["tr", "Türkçe"], ["en", "English"]], lang, (v) => {
      saveLang(v);
      location.reload();
    }));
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
              if (!exists && pw.value !== again.value) throw L("Parolalar aynı değil", "The passwords do not match");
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
      h("h1", {}, exists ? L("Tekrar hoş geldin", "Welcome back") : L("Kasanı oluştur", "Create your vault")),
      h(
        "p",
        { class: "muted" },
        exists
          ? L("Sunucularını görmek için ana parolanı gir.", "Enter your master password to see your hosts.")
          : L("Sunucu listen bu parolayla şifrelenir. Parolayı unutursan kurtarma yolu yok.", "This password encrypts your host list. It cannot be recovered if you forget it."),
      ),
      field(L("Ana parola", "Master password"), pw, exists ? undefined : L("En az 10 karakter", "At least 10 characters")),
      !exists && field(L("Ana parola (tekrar)", "Master password (again)"), again),
      error,
      go,
      language,
    ),
  );
  lockScreen.prepend(dragRegion(h("div", { class: "lock-bar" }, windowControls())));
  root.append(lockScreen);
  pw.focus();
}

async function enter() {
  locked = false;
  try {
    await loadAll();
  } catch (e) {
    locked = true;
    throw e;
  }
  lockScreen.remove();
  shell.inert = false;
  shell.classList.remove("hidden");
  workspace.focus();
  void refreshBitwarden();
}

async function boot() {
  document.documentElement.lang = lang;
  applyUiTheme();
  await applyFrame();
  confirmClose(
    () => workspace.hasSessions() || tunnels.activeCount() > 0,
    () => ask(
      L("Halat kapatılsın mı?", "Quit Halat?"),
      L("Açık oturumlar ve tüneller kapanacak.", "Open sessions and tunnels will be closed."),
      L("Kapat", "Quit"),
      undefined,
      true,
    ),
  );
  onThemeChange(() => workspace.applyPrefs());
  await api.setLanguage(lang);
  // Terminal hücre ölçümü için font önceden hazır olmalı.
  await Promise.all(["400", "700"].map((w) => document.fonts.load(`${w} 14px "JetBrains Mono"`, "Ağ")));
  shell.inert = true;
  shell.classList.add("hidden");
  root.append(shell);
  broadcastBtn.disabled = splitRightBtn.disabled = splitDownBtn.disabled = true;
  // Webview yenilense bile kasa yalnızca parola ile açılır.
  const { unlocked } = await api.vaultStatus();
  if (unlocked) await api.vaultLock();
  await showLock();
}

boot().catch((e) => {
  root.textContent = errorText(e);
});
