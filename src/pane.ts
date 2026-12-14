import { Terminal, type IBufferLine, type IDecoration, type IMarker } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, hostLabel, protocolOf, type SessionEvent, type Stats, type Target } from "./api";
import { ask, errorText, h, icon, iconButton, popupMenu, toast } from "./dom";
import { L } from "./i18n";
import { clipboardKey, findHighlights, formatBytes, osc7Path, parseOsc52, pasteNeedsConfirm } from "./input";
import { keysFor, pretty, type Action } from "./keys";
import type { Rect } from "./layout";
import { effective, fontStack, type Effective, type Prefs } from "./prefs";
import { isPrompt, promptForm, type PromptEvent } from "./prompts";
import { findScheme } from "./schemes";
import { hostColor, themeKind, toXterm } from "./theme";

export type PaneState = "connecting" | "connected" | "closed";

export interface PaneHooks {
  prefs(): Prefs;
  focus(p: Pane): void;
  input(p: Pane, data: string): void;
  /** Yapıştırılacak metnin gideceği paneller */
  targets(p: Pane): Pane[];
  action(a: Action, p: Pane): void;
  changed(): void;
  shortcut(e: KeyboardEvent): boolean;
  /** Paneli kendi sekmesine taşır. */
  toTab(p: Pane): void;
  /** Açık anahtarı bu sunucunun authorized_keys dosyasına ekleme penceresi */
  installKey(p: Pane, session: number): void;
}

/** Bağlantı koparsa bekleme süreleri (saniye); sonra vazgeçilir. */
const RETRY_DELAYS = [2, 5, 10, 20, 30, 60];
/** Bu hatalarda yeniden denemek anlamsız ya da tehlikeli. */
const NO_RETRY = /iptal|cancel|ANAHTARI DEĞİŞMİŞ|HOST KEY CHANGED|reddedildi|rejected|onaylanmadı|not accepted/i;

const MAC = navigator.platform.startsWith("Mac");
const MAX_DECORATIONS = 400;
let counter = 0;
let mouseHintShown = false;

/** Metin konumu -> terminal sütunu. Geniş karakterler iki sütun kaplar. */
function lineColumns(line: IBufferLine): number[] {
  const out: number[] = [];
  for (let x = 0; x < line.length; x++) {
    const cell = line.getCell(x);
    if (!cell || cell.getWidth() === 0) continue;
    for (let i = 0; i < (cell.getChars().length || 1); i++) out.push(x);
  }
  out.push(line.length);
  return out;
}

export class Pane {
  readonly id = `pane-${++counter}`;
  readonly el: HTMLElement;
  state: PaneState = "connecting";
  /** Yayın modunda bu panele yazılmaz. */
  muted = false;
  /** Kabuğun bildirdiği klasör (OSC 7) */
  cwd: string | null = null;
  onCwd: (() => void) | null = null;
  private term: Terminal;
  private fit = new FitAddon();
  private search = new SearchAddon();
  private session: number | null = null;
  /** Her bağlantı denemesini ayırır; eski denemenin geç olayları yok sayılır. */
  private run = 0;
  private disposed = false;
  private overlay: HTMLElement | null = null;
  private pendingPrompt: number | null = null;
  private body: HTMLElement;
  private statusEl = h("span", { class: "pane-status" });
  private statsEl = h("span", { class: "pane-stats" });
  private recordEl = h("span", { class: "recording", hidden: true }, icon("record"), L("Kayıt", "REC"));
  private muteBtn: HTMLButtonElement;
  private prodEl = h("span", { class: "prod" }, L("ÜRETİM", "PRODUCTION"));
  private unacked = 0;
  private resizeTimer = 0;
  private retry = 0;
  private retryTimer = 0;
  /** Bağlantı kurulmuş ve sonra kopmuşsa otomatik yeniden denenir. */
  private retrying = false;
  private cwdTimer = 0;
  /** Yapıştırma tek tek panellere yapılırken yayın tekrar devreye girmesin. */
  private direct = false;
  private recording = false;
  private statsOn = false;
  private scanned: IMarker | null = null;
  private decorations: IDecoration[] = [];

  constructor(readonly target: Target, private hooks: PaneHooks) {
    // macOS'ta seçim için Shift yerine Option kullanılır.
    this.term = new Terminal({ allowProposedApi: true, cursorWidth: 2, macOptionClickForcesSelection: true });
    this.term.loadAddon(this.fit);
    this.term.loadAddon(this.search);
    this.term.loadAddon(new Unicode11Addon());
    this.term.unicode.activeVersion = "11";
    this.term.loadAddon(
      new WebLinksAddon((e, uri) => {
        // Yanlışlıkla açılmasın: bağlantı için Ctrl/Cmd + tık gerekir.
        if (e.ctrlKey || e.metaKey) openUrl(uri).catch((err) => toast(errorText(err), "error"));
      }),
    );
    // Programlar (tmux, vim, Claude Code) kendi seçtikleri metni panoya yazabilir; okuyamaz.
    this.term.parser.registerOscHandler(52, (data) => {
      const text = this.hooks.prefs().osc52 ? parseOsc52(data) : null;
      if (text) {
        writeText(text).then(
          () => toast(L("Program panoya kopyaladı", "The program copied to the clipboard")),
          (e) => toast(errorText(e), "error"),
        );
      }
      return true;
    });
    this.term.parser.registerOscHandler(7, (data) => {
      const path = osc7Path(data);
      if (path && path !== this.cwd) {
        this.cwd = path;
        this.onCwd?.();
      }
      return true;
    });

    const act = (a: Action) => () => hooks.action(a, this);
    this.muteBtn = iconButton("mute", L("Bu panele yayın yapma", "Exclude from broadcast"), () => this.toggleMute(), "mute-btn");
    const header = h(
      "header",
      { class: "pane-head", ondblclick: act("zoom") },
      h("span", { class: "pane-dot" }),
      this.prodEl,
      h("strong", {}, this.title),
      this.subtitle !== this.title && h("span", { class: "pane-sub" }, this.subtitle),
      this.recordEl,
      this.statusEl,
      this.statsEl,
      h(
        "div",
        { class: "pane-actions", ondblclick: (e: Event) => e.stopPropagation() },
        this.muteBtn,
        iconButton("more", L("Diğer işlemler", "More actions"), (e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          this.openMenu(r.left, r.bottom + 2);
        }),
        iconButton("splitRight", L("Sağa böl", "Split right"), act("splitRight")),
        iconButton("splitDown", L("Aşağı böl", "Split down"), act("splitDown")),
        iconButton("zoom", L("Büyüt veya küçült", "Zoom in or out"), act("zoom")),
        iconButton("close", L("Paneli kapat", "Close pane"), act("closePane")),
      ),
    );
    this.body = h("div", { class: "pane-body" });
    this.el = h(
      "section",
      { class: "pane", "data-state": this.state, onmousedown: () => hooks.focus(this), onfocusin: () => hooks.focus(this) },
      header,
      this.body,
    );
    this.el.style.setProperty("--host", target.kind === "ssh" ? hostColor(target.host.color) : "var(--muted)");
    this.applyPrefs();
  }

  get title(): string {
    const t = this.target;
    if (t.kind === "ssh") return t.host.name;
    if (t.kind === "local") return L("Yerel terminal", "Local terminal");
    if (t.kind === "docker") return t.docker.name;
    return t.oc.op === "debug" ? `node/${t.oc.node}` : t.oc.pod;
  }

  private get subtitle(): string {
    const t = this.target;
    if (t.kind === "ssh") return hostLabel(t.host);
    if (t.kind === "oc") return t.oc.op === "debug" ? "oc debug" : `${t.oc.namespace} · ${t.oc.container}`;
    if (t.kind === "docker") return `${t.docker.image}${t.docker.root ? " · root" : ""}`;
    return this.title;
  }

  private get effective(): Effective {
    return effective(this.hooks.prefs(), this.target.kind === "ssh" ? this.target.host : undefined);
  }

  get production() {
    return this.effective.production;
  }

  /** SFTP gibi özellikler için açık SSH oturumunun numarası */
  get sshSession(): number | null {
    // Telnet ve seri portta SFTP, durum ve klasör takibi yok.
    return this.isSsh && this.state === "connected" ? this.session : null;
  }

  get isSsh(): boolean {
    return this.target.kind === "ssh" && protocolOf(this.target.host) === "ssh";
  }

  applyPrefs() {
    const prefs = this.hooks.prefs();
    const e = this.effective;
    const scheme = findScheme(e.scheme, prefs.customSchemes, themeKind());
    Object.assign(this.term.options, {
      theme: toXterm(scheme),
      fontFamily: fontStack(e.fontFamily),
      fontSize: e.fontSize,
      lineHeight: e.lineHeight,
      cursorStyle: e.cursorStyle,
      cursorBlink: e.cursorBlink,
      scrollback: e.scrollback,
      // Düşük kontrastlı şemalarda da okunabilir kalsın.
      minimumContrastRatio: 2.5,
    });
    this.body.style.background = scheme.background;
    this.el.classList.toggle("production", e.production);
    this.prodEl.hidden = !e.production;
    if (!prefs.highlightOn) this.clearHighlights();
    this.updateStats();
    this.refit();
  }

  /** DOM'a eklendikten sonra çağrılır; ölçüm için görünür olmalıdır. */
  mount() {
    const screen = h("div", { class: "term" });
    this.body.append(screen);
    this.term.open(screen);
    // WebKitGTK'da WebGL, odakta olmayan panelin son karesini çizmeyebiliyor.
    // Linux'ta DOM çizici kullan; yayın modunda eski ekran göstermek yanıltıcı olur.
    if (!navigator.userAgent.includes("Linux")) {
      try {
        const gl = new WebglAddon();
        gl.onContextLoss(() => gl.dispose());
        this.term.loadAddon(gl);
      } catch {
        // WebGL yoksa xterm DOM ile çizer.
      }
    }
    this.term.onData((d) => {
      if (this.state === "closed") {
        if (d === "\r") {
          this.retry = 0;
          void this.connect();
        } else if (d === "\x1b" && this.retryTimer) {
          this.stopRetry();
          this.term.write(`\x1b[90m${L("Otomatik yeniden bağlanma durduruldu. Enter: bağlan.", "Automatic reconnect stopped. Enter: connect.")}\x1b[0m\r\n`);
        }
        return;
      }
      if (this.direct) return this.send(d);
      this.hooks.input(this, d);
      if (d.includes("\r")) this.scheduleCwd();
    });
    this.term.onResize(({ cols, rows }) => {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => {
        if (this.session !== null) void api.resize(this.session, cols, rows);
      }, 60);
    });
    this.term.onWriteParsed(() => this.highlight());
    this.term.attachCustomKeyEventHandler((e) => this.onKey(e));
    this.setupMouse(screen);
    this.refit();
    void this.connect();
  }

  private onKey(e: KeyboardEvent): boolean {
    if (e.type !== "keydown") return true;
    const clip = clipboardKey(e, {
      selection: this.term.hasSelection(),
      ctrlVPaste: this.hooks.prefs().ctrlVPaste,
      mac: MAC,
    });
    if (clip) {
      e.preventDefault();
      // Seçim kalkar; ikinci Ctrl+C komutu durdurabilir.
      if (clip === "copy") void this.copy(true);
      else void this.paste();
      return false;
    }
    return !this.hooks.shortcut(e);
  }

  private setupMouse(screen: HTMLElement) {
    // Fareyi kullanan programlarda (tmux, Claude Code tam ekran) varsayılan olarak sürükleme metin
    // seçer; Shift (macOS'ta Option) basılıysa fare programa gider. xterm bu kararı fareye basıldığı
    // anda değiştirici tuşa bakarak verdiği için tuş, xterm'den önce tersine çevrilir.
    screen.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || this.hooks.prefs().mouseSelect !== "text") return;
      if (this.term.modes.mouseTrackingMode === "none") return;
      const key = MAC ? "altKey" : "shiftKey";
      Object.defineProperty(e, key, { value: !e[key] });
    }, true);
    let start: { x: number; y: number } | null = null;
    screen.addEventListener("mousedown", (e) => {
      start = e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
    }, true);
    const up = (e: MouseEvent) => {
      if (this.disposed) return window.removeEventListener("mouseup", up);
      if (!start || e.button !== 0) return;
      const dragged = Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8;
      start = null;
      // xterm seçimi aynı olayda günceller; sonrasını bekle.
      setTimeout(() => {
        if (this.disposed) return;
        const prefs = this.hooks.prefs();
        if (this.term.hasSelection()) {
          if (prefs.copyOnSelect) void this.copy(false, true);
        } else if (dragged && !mouseHintShown && prefs.mouseSelect === "program" && this.term.modes.mouseTrackingMode !== "none") {
          mouseHintShown = true;
          toast(L(
            "Bu program fareyi kullanıyor. Metin seçmek için Shift'i basılı tutarak sürükle ya da Ayarlar > Terminal'den fare davranışını değiştir.",
            "This program is using the mouse. Hold Shift while dragging to select text, or change the mouse behavior in Settings > Terminal.",
          ));
        }
      }, 0);
    };
    window.addEventListener("mouseup", up);
    screen.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const mode = this.hooks.prefs().rightClick;
      if (mode === "menu") this.openMenu(e.clientX, e.clientY);
      else if (mode === "copyPaste" && this.term.hasSelection()) void this.copy(true);
      else void this.paste();
    });
  }

  openMenu(x: number, y: number) {
    const custom = this.hooks.prefs().shortcuts;
    const hint = (a: Action) => pretty(keysFor(a, custom));
    const connected = this.state === "connected";
    popupMenu(x, y, [
      { label: L("Kopyala", "Copy"), hint: hint("copy"), disabled: !this.term.hasSelection(), run: () => void this.copy(true) },
      { label: L("Yapıştır", "Paste"), hint: hint("paste"), disabled: !connected, run: () => void this.paste() },
      { label: L("Tümünü seç", "Select all"), run: () => (this.term.selectAll(), this.focus()) },
      { label: L("Ara", "Find"), icon: "search", hint: hint("find"), run: () => this.openSearch() },
      { label: L("Ekranı ve geçmişi temizle", "Clear screen and history"), run: () => (this.term.clear(), this.focus()) },
      "separator",
      { label: L("Sağa böl", "Split right"), icon: "splitRight", hint: hint("splitRight"), run: () => this.hooks.action("splitRight", this) },
      { label: L("Aşağı böl", "Split down"), icon: "splitDown", hint: hint("splitDown"), run: () => this.hooks.action("splitDown", this) },
      "separator",
      {
        label: this.recording ? L("Kaydı durdur", "Stop recording") : L("Oturumu kaydet", "Record session"),
        icon: "record",
        disabled: !connected,
        run: () => void this.toggleRecording(),
      },
      {
        label: this.muted ? L("Yayına dahil et", "Include in broadcast") : L("Yayına dahil etme", "Exclude from broadcast"),
        icon: "broadcast",
        run: () => this.toggleMute(),
      },
      { label: L("Yeniden bağlan", "Reconnect"), icon: "refresh", disabled: this.state !== "closed", run: () => (void this.connect(), this.focus()) },
      { label: L("Yeni sekmeye taşı", "Move to new tab"), hint: hint("paneToTab"), run: () => this.hooks.toTab(this) },
      ...(this.isSsh
        ? [{
            label: L("SSH anahtarımı bu sunucuya ekle…", "Add my SSH key to this server…"),
            icon: "key" as const,
            disabled: this.sshSession === null,
            run: () => this.sshSession !== null && this.hooks.installKey(this, this.sshSession),
          }]
        : []),
    ]);
  }

  private toggleMute() {
    this.muted = !this.muted;
    this.el.classList.toggle("muted-pane", this.muted);
    this.muteBtn.classList.toggle("on", this.muted);
    this.muteBtn.setAttribute("aria-pressed", String(this.muted));
    this.hooks.changed();
    this.focus();
  }

  // ---- Pano ----

  async copy(clear: boolean, silent = false) {
    const text = this.term.getSelection();
    if (!text) {
      // Kopyala kısayolu sessizce hiçbir şey yapmasın; kullanıcı neden kopyalanmadığını bilsin.
      if (!silent) toast(L("Kopyalanacak seçili metin yok. Önce fareyle metni seç.", "Nothing is selected. Select text with the mouse first."));
      return;
    }
    try {
      await writeText(text);
      if (clear) this.term.clearSelection();
      if (!silent) toast(L("Kopyalandı", "Copied"));
    } catch (e) {
      toast(L("Kopyalanamadı: ", "Could not copy: ") + errorText(e), "error");
    }
  }

  async paste() {
    let text: string;
    try {
      text = await readText();
    } catch {
      return; // Pano boş ya da metin değil.
    }
    if (text) await this.pasteText(text);
  }

  async pasteText(text: string) {
    const targets = this.hooks.targets(this);
    const broadcast = targets.length > 1;
    if (pasteNeedsConfirm(text, { confirm: this.hooks.prefs().confirmPaste, broadcast })) {
      const lines = text.split(/\r\n|\r|\n/);
      const shown = lines.slice(0, 12).join("\n").slice(0, 1500) + (lines.length > 12 ? "\n…" : "");
      const ok = await ask(
        L("Çok satırlı metin yapıştırılsın mı?", "Paste multi-line text?"),
        broadcast
          ? L(`Metin ${targets.length} panele gidecek ve komutlar hemen çalışabilir.`, `The text will go to ${targets.length} panes, and commands may run right away.`)
          : L("Satır sonları komutları hemen çalıştırabilir.", "Line breaks may run commands right away."),
        L("Yapıştır", "Paste"),
        shown,
      );
      if (!ok) return this.focus();
    }
    // Her panelin bracketed paste durumu farklı olabilir; metni kendi terminali hazırlar.
    for (const p of targets) p.pasteDirect(text);
    this.focus();
  }

  private pasteDirect(text: string) {
    if (this.state !== "connected") return;
    this.direct = true;
    try {
      this.term.paste(text);
    } finally {
      this.direct = false;
    }
    this.scheduleCwd();
  }

  // ---- Bağlantı ----

  private stopRetry() {
    clearTimeout(this.retryTimer);
    this.retryTimer = 0;
    this.retrying = false;
    this.retry = 0;
  }

  async connect() {
    if (this.disposed) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = 0;
    const run = ++this.run;
    this.session = null;
    this.unacked = 0;
    this.cwd = null;
    this.setState("connecting");
    this.setStatus(L("Bağlanıyor", "Connecting"));
    try {
      const id = await api.open(
        this.target,
        this.term.cols,
        this.term.rows,
        (e) => this.onEvent(run, e),
        (d) => run === this.run && this.onData(run, d),
      );
      if (run !== this.run || this.disposed) {
        void api.close(id);
        return;
      }
      // Oturum, yanıt gelmeden kapanmış olabilir (ör. hemen çıkan komut).
      if (this.state === "closed") return;
      this.session = id;
      this.flushAck();
      // Komut yanıtı gelene kadar pencere boyutu değişmiş olabilir.
      void api.resize(id, this.term.cols, this.term.rows);
      this.updateStats();
      this.hooks.changed();
    } catch (e) {
      this.onEvent(run, { type: "closed", reason: errorText(e) });
    }
  }

  private onData(run: number, d: Uint8Array) {
    this.term.write(d, () => {
      if (run !== this.run) return;
      this.unacked += d.length;
      if (this.unacked > 64 * 1024) this.flushAck();
    });
  }

  private flushAck() {
    if (this.session === null || !this.unacked) return;
    void api.ack(this.session, this.unacked);
    this.unacked = 0;
  }

  private onEvent(run: number, e: SessionEvent) {
    if (this.disposed || run !== this.run) {
      if (isPrompt(e)) void api.reply(e.promptId, null);
      return;
    }
    if (isPrompt(e)) return this.showPrompt(e);
    switch (e.type) {
      case "status":
        this.setStatus(e.text);
        break;
      case "connected":
        this.retry = 0;
        this.retrying = this.target.kind === "ssh";
        this.setState("connected");
        this.setStatus("");
        this.updateStats();
        break;
      case "closed":
        this.onClosed(e.reason);
        break;
    }
  }

  private onClosed(rawReason: string | null) {
    this.clearOverlay();
    this.session = null;
    this.statsOn = this.recording = false;
    this.statsEl.textContent = "";
    this.recordEl.hidden = true;
    this.setState("closed");
    this.setStatus(L("Kapalı", "Closed"));
    // Ham hata metni uzaktan gelebilir; kontrol karakterlerini terminale yazma.
    const reason = rawReason?.replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
    const run = this.run;
    // Önce bekleyen çıktının çizilmesini bekle; etkin ekran ancak o zaman kesinleşir.
    this.term.write("", () => {
      if (this.disposed || run !== this.run) return;
      // Tam ekran uygulamadan (vim, top) kopulduysa normal ekrana dön. Normal ekranda
      // gönderilirse ?1049l imleci eski konumuna götürür ve mesaj çıktının üstüne yazılır.
      const leaveAlt = this.term.buffer.active.type === "alternate" ? "\x1b[?1049l" : "";
      // Fare ve özel yapıştırma modlarını kapat, imleci göster.
      const reset = "\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?25h\x1b[0m";
      const ended = L("Oturum kapandı.", "Session closed.");
      let again = L("Yeniden bağlanmak için Enter'a bas.", "Press Enter to reconnect.");
      // Kullanıcı çıkış yapmadıysa (hata ile kapandıysa) kısa aralıklarla yeniden dene.
      const auto = reason && this.retrying && this.hooks.prefs().autoReconnect && !NO_RETRY.test(reason);
      if (auto && this.retry < RETRY_DELAYS.length) {
        const wait = RETRY_DELAYS[this.retry++];
        again = L(
          `${wait} sn sonra yeniden bağlanılacak (${this.retry}/${RETRY_DELAYS.length}). Enter: şimdi, Esc: vazgeç.`,
          `Reconnecting in ${wait}s (${this.retry}/${RETRY_DELAYS.length}). Enter: now, Esc: stop.`,
        );
        this.retryTimer = window.setTimeout(() => void this.connect(), wait * 1000);
      } else {
        this.stopRetry();
      }
      this.term.write(
        `${leaveAlt}${reset}\r\n${reason ? `\x1b[31m${reason}` : `\x1b[90m${ended}`}\x1b[0m\r\n\x1b[90m${again}\x1b[0m\r\n`,
      );
    });
  }

  private showPrompt(e: PromptEvent) {
    this.clearOverlay();
    this.pendingPrompt = e.promptId;
    const { form, focus } = promptForm(e, (a) => this.answer(a));
    this.overlay = h(
      "div",
      { class: "pane-overlay", onkeydown: (ev: KeyboardEvent) => ev.key === "Escape" && this.answer(null) },
      form,
    );
    this.body.append(this.overlay);
    if (this.el.classList.contains("active")) focus.focus();
  }

  private answer(answers: string[] | null) {
    const id = this.pendingPrompt;
    this.pendingPrompt = null;
    this.clearOverlay();
    if (id !== null) void api.reply(id, answers);
    this.focus();
  }

  private clearOverlay() {
    if (this.pendingPrompt !== null) void api.reply(this.pendingPrompt, null);
    this.pendingPrompt = null;
    this.overlay?.remove();
    this.overlay = null;
  }

  // ---- Sunucu durumu, kayıt, klasör ----

  private updateStats() {
    const want = this.hooks.prefs().showStats && this.sshSession !== null;
    if (want === this.statsOn) return;
    this.statsOn = want;
    const id = this.session;
    if (id === null) return;
    if (!want) {
      this.statsEl.textContent = "";
      void api.stopStats(id);
      return;
    }
    const show = (s: Stats) => {
      if (id !== this.session || !this.statsOn) return;
      if (!s.supported) {
        this.statsEl.textContent = "";
        return;
      }
      const cpu = s.cpu === null ? "…" : `%${Math.round(s.cpu)}`;
      const disk = s.diskTotal ? `%${Math.round((100 * s.diskUsed) / s.diskTotal)}` : "?";
      this.statsEl.textContent =
        `CPU ${cpu} · RAM ${formatBytes(s.memUsed)}/${formatBytes(s.memTotal)} · Disk ${disk} · ${L("Yük", "Load")} ${s.load}`;
    };
    api.startStats(id, show).catch(() => {}); // Sunucu ek kanala izin vermiyorsa durum gösterilmez.
  }

  private async toggleRecording() {
    const id = this.session;
    if (id === null) return;
    try {
      if (this.recording) {
        await api.stopRecording(id);
        this.recording = false;
        toast(L("Kayıt durduruldu", "Recording stopped"));
      } else {
        const ok = await ask(
          L("Oturum kaydedilsin mi?", "Record this session?"),
          L(
            "Terminalde görünen her şey düz metin olarak diske yazılır. Ekranda parola veya anahtar görünürse onlar da kaydedilir.",
            "Everything shown in the terminal is saved to disk as plain text, including any passwords or keys that appear on screen.",
          ),
          L("Kaydı başlat", "Start recording"),
        );
        if (!ok || id !== this.session) return;
        const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000);
        const stamp = now.toISOString().slice(0, 19).replace(/:/g, "").replace("T", "-");
        const path = await api.startRecording(id, `${this.title}-${stamp}`);
        this.recording = true;
        toast(L("Kayıt dosyası: ", "Recording to: ") + path);
      }
      this.recordEl.hidden = !this.recording;
    } catch (e) {
      toast(errorText(e), "error");
    }
    this.focus();
  }

  /** Komut çalıştıktan sonra klasör değişmiş olabilir. */
  private scheduleCwd() {
    if (!this.onCwd) return;
    clearTimeout(this.cwdTimer);
    this.cwdTimer = window.setTimeout(() => this.onCwd?.(), 700);
  }

  // ---- Vurgulama ----

  private clearHighlights() {
    for (const d of this.decorations) d.dispose();
    this.decorations = [];
    this.scanned?.dispose();
    this.scanned = null;
  }

  /** Tamamlanan yeni satırları tarar. Tam ekran uygulamalarda çalışmaz. */
  private highlight() {
    const prefs = this.hooks.prefs();
    const buf = this.term.buffer.active;
    if (!prefs.highlightOn || !prefs.highlights.length || buf.type !== "normal") return;
    const cursor = buf.baseY + buf.cursorY;
    // clear veya Ctrl+L sonrası imleç yukarı döner; oradan yeniden başla.
    const from = this.scanned && !this.scanned.isDisposed ? Math.min(this.scanned.line, cursor) : buf.baseY;
    for (let y = Math.max(from, cursor - 500); y < cursor; y++) {
      const line = buf.getLine(y);
      const text = line?.translateToString(true);
      if (!line || !text) continue;
      const found = findHighlights(text, prefs.highlights);
      const columns = found.length ? lineColumns(line) : [];
      for (const m of found) {
        const x = columns[m.start] ?? m.start;
        const end = columns[m.start + m.length] ?? x + m.length;
        const marker = this.term.registerMarker(y - cursor);
        const d = marker && this.term.registerDecoration({
          marker, x, width: end - x, foregroundColor: m.color, layer: "top",
        });
        if (d) this.decorations.push(d);
      }
    }
    while (this.decorations.length > MAX_DECORATIONS) this.decorations.shift()?.dispose();
    this.scanned?.dispose();
    this.scanned = this.term.registerMarker(0) ?? null;
  }

  openSearch() {
    const existing = this.body.querySelector<HTMLInputElement>(".term-search input");
    if (existing) {
      existing.select();
      return;
    }
    const done = () => {
      this.search.clearDecorations();
      bar.remove();
      this.focus();
    };
    const label = L("Terminalde ara", "Find in terminal");
    const input = h("input", {
      type: "text",
      placeholder: label,
      "aria-label": label,
      spellcheck: "false",
      oninput: () => this.search.findNext(input.value, { incremental: true }),
      onkeydown: (e: KeyboardEvent) => {
        if (e.key === "Escape") done();
        else if (e.key === "Enter") {
          if (e.shiftKey) this.search.findPrevious(input.value);
          else this.search.findNext(input.value);
        }
      },
    });
    const bar = h("div", { class: "term-search" }, input, iconButton("close", L("Aramayı kapat", "Close search"), done));
    this.body.append(bar);
    input.focus();
  }

  private setState(s: PaneState) {
    this.state = s;
    this.el.dataset.state = s;
    this.hooks.changed();
  }

  private setStatus(text: string) {
    this.statusEl.textContent = text;
    this.statusEl.title = text;
  }

  send(data: string) {
    if (this.session !== null && this.state === "connected") void api.write(this.session, data);
  }

  place(r: Rect) {
    Object.assign(this.el.style, {
      left: `${r.x}px`,
      top: `${r.y}px`,
      width: `${r.w}px`,
      height: `${r.h}px`,
    });
    this.refit();
  }

  refit() {
    if (this.term.element && this.el.offsetParent) this.fit.fit();
  }

  focus() {
    const input = this.overlay?.querySelector<HTMLElement>("input, button.primary");
    if (input) input.focus();
    else this.term.focus();
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.retryTimer);
    this.onCwd = null;
    clearTimeout(this.cwdTimer);
    this.clearOverlay();
    if (this.session !== null) void api.close(this.session);
    this.run++;
    this.term.dispose();
    this.el.remove();
  }
}
