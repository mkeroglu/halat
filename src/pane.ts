import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, type SessionEvent, type Target } from "./api";
import { errorText, h, iconButton, toast } from "./dom";
import type { Rect } from "./layout";
import { hostColor, terminalTheme, TERMINAL_FONT } from "./theme";

export type PaneState = "connecting" | "connected" | "closed";

export interface PaneHooks {
  focus(p: Pane): void;
  input(p: Pane, data: string): void;
  close(p: Pane): void;
  split(p: Pane, dir: "row" | "col"): void;
  zoom(p: Pane): void;
  changed(): void;
  shortcut(e: KeyboardEvent): boolean;
}

let counter = 0;

export class Pane {
  readonly id = `pane-${++counter}`;
  readonly el: HTMLElement;
  state: PaneState = "connecting";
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
  private unacked = 0;
  private resizeTimer = 0;

  constructor(readonly target: Target, fontSize: number, private hooks: PaneHooks) {
    this.term = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      cursorStyle: "bar",
      cursorWidth: 2,
      fontFamily: TERMINAL_FONT,
      fontSize,
      lineHeight: 1.2,
      scrollback: 10000,
      theme: terminalTheme,
    });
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

    const sub = target.kind === "ssh" ? `${target.host.user ? target.host.user + "@" : ""}${target.host.address}` : "";
    const header = h(
      "header",
      { class: "pane-head", ondblclick: () => hooks.zoom(this) },
      h("span", { class: "pane-dot" }),
      h("strong", {}, this.title),
      sub !== this.title && h("span", { class: "pane-sub" }, sub),
      this.statusEl,
      h(
        "div",
        { class: "pane-actions", ondblclick: (e: Event) => e.stopPropagation() },
        iconButton("splitRight", "Sağa böl (Ctrl+Shift+D)", () => hooks.split(this, "row")),
        iconButton("splitDown", "Aşağı böl (Ctrl+Shift+E)", () => hooks.split(this, "col")),
        iconButton("zoom", "Büyüt veya küçült (Ctrl+Shift+Z)", () => hooks.zoom(this)),
        iconButton("close", "Paneli kapat (Ctrl+Shift+W)", () => hooks.close(this)),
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
  }

  get title() {
    return this.target.kind === "ssh" ? this.target.host.name : "Yerel terminal";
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
        if (d === "\r") void this.connect();
        return;
      }
      this.hooks.input(this, d);
    });
    this.term.onResize(({ cols, rows }) => {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => {
        if (this.session !== null) void api.resize(this.session, cols, rows);
      }, 60);
    });
    this.term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      const mod = e.ctrlKey && e.shiftKey && !e.altKey;
      const cmd = e.metaKey && navigator.platform.startsWith("Mac");
      if ((mod && e.code === "KeyC") || (cmd && e.code === "KeyC")) {
        e.preventDefault();
        void this.copy();
        return false;
      }
      if ((mod && e.code === "KeyV") || (cmd && e.code === "KeyV")) {
        e.preventDefault();
        void this.paste();
        return false;
      }
      if (mod && e.code === "KeyF") {
        e.preventDefault();
        this.openSearch();
        return false;
      }
      return !this.hooks.shortcut(e);
    });
    screen.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (this.term.hasSelection()) void this.copy().then(() => this.term.clearSelection());
      else void this.paste();
    });
    this.refit();
    void this.connect();
  }

  private async copy() {
    const text = this.term.getSelection();
    if (text) await writeText(text).catch((e) => toast(errorText(e), "error"));
  }

  private async paste() {
    try {
      const text = await readText();
      if (text && this.state === "connected") this.term.paste(text);
    } catch {
      // Pano boş ya da metin değil.
    }
  }

  async connect() {
    if (this.disposed) return;
    const run = ++this.run;
    this.session = null;
    this.unacked = 0;
    this.setState("connecting");
    this.setStatus("Bağlanıyor");
    try {
      const id = await api.open(
        this.target,
        this.term.cols,
        this.term.rows,
        (e) => run === this.run && this.onEvent(e),
        (d) => run === this.run && this.onData(run, d),
      );
      if (run !== this.run || this.disposed) {
        void api.close(id);
        return;
      }
      this.session = id;
      this.flushAck();
      // Komut yanıtı gelene kadar pencere boyutu değişmiş olabilir.
      void api.resize(id, this.term.cols, this.term.rows);
    } catch (e) {
      if (run === this.run) this.onEvent({ type: "closed", reason: errorText(e) });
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

  private onEvent(e: SessionEvent) {
    if (this.disposed) {
      if ("promptId" in e) void api.reply(e.promptId, null);
      return;
    }
    switch (e.type) {
      case "status":
        this.setStatus(e.text);
        break;
      case "connected":
        this.setState("connected");
        this.setStatus("");
        break;
      case "closed": {
        this.clearOverlay();
        this.session = null;
        this.setState("closed");
        this.setStatus("Kapalı");
        // Ham hata metni uzaktan gelebilir; kontrol karakterlerini terminale yazma.
        const reason = e.reason?.replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
        const run = this.run;
        // Önce bekleyen çıktının çizilmesini bekle; etkin ekran ancak o zaman kesinleşir.
        this.term.write("", () => {
          if (this.disposed || run !== this.run) return;
          // Tam ekran uygulamadan (vim, top) kopulduysa normal ekrana dön. Normal ekranda
          // gönderilirse ?1049l imleci eski konumuna götürür ve mesaj çıktının üstüne yazılır.
          const leaveAlt = this.term.buffer.active.type === "alternate" ? "\x1b[?1049l" : "";
          // Fare ve özel yapıştırma modlarını kapat, imleci göster.
          const reset = "\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?25h\x1b[0m";
          this.term.write(
            leaveAlt + reset +
              (reason ? `\r\n\x1b[31m${reason}\x1b[0m` : "\r\n\x1b[90mOturum kapandı.\x1b[0m") +
              "\r\n\x1b[90mYeniden bağlanmak için Enter'a bas.\x1b[0m\r\n",
          );
        });
        break;
      }
      case "hostKey":
        this.askHostKey(e);
        break;
      case "prompt":
        this.askFields(e);
        break;
    }
  }

  private askHostKey(e: Extract<SessionEvent, { type: "hostKey" }>) {
    const ok = h("button", { class: "btn primary", type: "submit" }, "Güven ve bağlan");
    this.showOverlay(
      e.promptId,
      h(
        "form",
        { class: "pane-form", onsubmit: (ev: Event) => (ev.preventDefault(), this.answer(["accept"])) },
        h("h3", {}, "Bu sunucuya ilk kez bağlanıyorsun"),
        h("p", {}, "Parmak izini sunucu yöneticisinden doğrula. Sonraki bağlantılarda değişirse Halat bağlantıyı engeller."),
        h("dl", {}, h("dt", {}, e.address), h("dd", {}, e.algorithm), h("dd", { class: "mono" }, e.fingerprint)),
        h(
          "div",
          { class: "row end" },
          h("button", { class: "btn", type: "button", onclick: () => this.answer(null) }, "Vazgeç"),
          ok,
        ),
      ),
      ok,
    );
  }

  private askFields(e: Extract<SessionEvent, { type: "prompt" }>) {
    const inputs = e.fields.map((f) =>
      h("input", { type: f.echo ? "text" : "password", autocomplete: "off", spellcheck: "false" }),
    );
    this.showOverlay(
      e.promptId,
      h(
        "form",
        { class: "pane-form", onsubmit: (ev: Event) => (ev.preventDefault(), this.answer(inputs.map((i) => i.value))) },
        h("h3", {}, e.title),
        ...e.fields.map((f, i) => h("label", { class: "field" }, h("span", {}, f.label), inputs[i])),
        h(
          "div",
          { class: "row end" },
          h("button", { class: "btn", type: "button", onclick: () => this.answer(null) }, "Vazgeç"),
          h("button", { class: "btn primary", type: "submit" }, "Devam"),
        ),
      ),
      inputs[0],
    );
  }

  private showOverlay(promptId: number, form: HTMLElement, focus?: HTMLElement) {
    this.clearOverlay();
    this.pendingPrompt = promptId;
    this.overlay = h(
      "div",
      { class: "pane-overlay", onkeydown: (e: KeyboardEvent) => e.key === "Escape" && this.answer(null) },
      form,
    );
    this.body.append(this.overlay);
    if (this.el.classList.contains("active")) focus?.focus();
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

  private openSearch() {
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
    const input = h("input", {
      type: "text",
      placeholder: "Terminalde ara",
      "aria-label": "Terminalde ara",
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
    const bar = h("div", { class: "term-search" }, input, iconButton("close", "Aramayı kapat", done));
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

  setFontSize(n: number) {
    this.term.options.fontSize = n;
    this.refit();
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
    this.clearOverlay();
    if (this.session !== null) void api.close(this.session);
    this.run++;
    this.term.dispose();
    this.el.remove();
  }
}
