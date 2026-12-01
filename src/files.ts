// SFTP paneli: etkin terminalin SSH bağlantısını kullanır.
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { api, type RemoteEntry, type TransferEvent } from "./api";
import { ask, askText, busy, errorText, fill, h, icon, iconButton, modal, popupMenu, toast, type MenuItem } from "./dom";
import { L, lang } from "./i18n";
import { formatBytes, joinPath, parentPath } from "./input";
import type { Pane } from "./pane";

let jobs = 0;

export class FilesPanel {
  readonly el = h("div", { class: "tool files" });
  private pane: Pane | null = null;
  private session: number | null = null;
  private path = "";
  private entries: RemoteEntry[] = [];
  private selected = new Set<string>();
  private follow = false;
  /** Eski isteklerin geç gelen yanıtlarını ayırır. */
  private seq = 0;
  private pathInput = h("input", {
    type: "text",
    class: "mono",
    spellcheck: "false",
    "aria-label": L("Klasör yolu", "Folder path"),
    onkeydown: (e: KeyboardEvent) => e.key === "Enter" && void this.load(this.pathInput.value),
  });
  private followBtn = iconButton("target", L("Terminalin klasörünü izle", "Follow the terminal's folder"), () => this.toggleFollow());
  private list = h("div", {
    class: "file-list",
    tabindex: "0",
    oncontextmenu: (e: MouseEvent) => {
      if ((e.target as Element).closest(".file")) return;
      e.preventDefault();
      this.selected.clear();
      this.draw();
      this.menu(e.clientX, e.clientY);
    },
    onkeydown: (e: KeyboardEvent) => this.onKey(e),
  });
  private message = h("p", { class: "empty-note" });
  private transfers = h("div", { class: "transfers" });
  private browser: HTMLElement;

  constructor() {
    this.browser = h(
      "div",
      { class: "file-browser" },
      h(
        "div",
        { class: "tool-bar" },
        iconButton("up", L("Üst klasör", "Parent folder"), () => void this.load(parentPath(this.path))),
        iconButton("home", L("Ev klasörü", "Home folder"), () => void this.load("")),
        iconButton("refresh", L("Yenile", "Refresh"), () => void this.load(this.path)),
        this.followBtn,
        h("span", { class: "spacer" }),
        iconButton("folder", L("Yeni klasör", "New folder"), () => void this.mkdir()),
        iconButton("upload", L("Dosya yükle", "Upload files"), () => void this.pickUpload()),
      ),
      this.pathInput,
      this.list,
    );
    this.el.append(this.message, this.browser, this.transfers);
    this.listenForDrops();
    this.setPane(null);
  }

  private get visible() {
    return this.el.isConnected && this.el.offsetParent !== null;
  }

  /** Etkin panel ya da bağlantı durumu değişince çağrılır. */
  setPane(pane: Pane | null) {
    const session = pane?.sshSession ?? null;
    const changed = pane !== this.pane || session !== this.session;
    if (this.pane && this.pane !== pane) this.pane.onCwd = null;
    this.pane = pane;
    this.session = session;
    this.browser.hidden = session === null;
    this.message.hidden = session !== null;
    this.message.textContent = L(
      "Dosyaları görmek için bağlı bir SSH paneli seç.",
      "Select a connected SSH pane to see its files.",
    );
    if (pane) pane.onCwd = this.follow ? () => void this.followNow() : null;
    if (!changed) return;
    this.seq++;
    this.entries = [];
    this.selected.clear();
    this.path = "";
    this.draw();
    if (session !== null) this.refresh();
  }

  /** Panel görünür olunca ilk listeyi yükler. */
  refresh() {
    if (this.session === null || !this.visible || this.path) return;
    if (this.follow) void this.followNow();
    else void this.load("");
  }

  private async load(path: string) {
    const id = this.session;
    if (id === null) return;
    const mine = ++this.seq;
    this.list.classList.add("loading");
    try {
      const r = await api.sftpList(id, path);
      if (mine !== this.seq) return;
      if (r.path !== this.path) this.selected.clear();
      this.path = r.path;
      this.entries = r.entries.sort(
        (a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, lang, { numeric: true }),
      );
      this.draw();
    } catch (e) {
      if (mine !== this.seq) return;
      toast(errorText(e), "error");
      this.pathInput.value = this.path;
    } finally {
      if (mine === this.seq) this.list.classList.remove("loading");
    }
  }

  private toggleFollow() {
    this.follow = !this.follow;
    this.followBtn.classList.toggle("on", this.follow);
    this.followBtn.setAttribute("aria-pressed", String(this.follow));
    if (this.pane) this.pane.onCwd = this.follow ? () => void this.followNow() : null;
    if (this.follow) void this.followNow();
  }

  private async followNow() {
    const { pane, session } = this;
    if (!pane || session === null || !this.visible) return;
    try {
      // Kabuk klasörünü bildiriyorsa (OSC 7) sunucuya sormaya gerek yok.
      const cwd = pane.cwd ?? (await api.sftpCwd(session));
      if (session === this.session && this.follow && cwd !== this.path) await this.load(cwd);
    } catch (e) {
      if (session !== this.session) return;
      if (this.follow) this.toggleFollow();
      toast(errorText(e), "error");
      if (!this.path) await this.load("");
    }
  }

  private draw() {
    this.pathInput.value = this.path;
    fill(
      this.list,
      ...this.entries.map((e) => {
        const date = e.modified ? new Date(e.modified * 1000).toLocaleString(lang, { dateStyle: "short", timeStyle: "short" }) : "";
        return h(
          "div",
          {
            class: `file ${this.selected.has(e.name) ? "selected" : ""}`,
            title: `${e.name}\n${date}\n${e.mode.toString(8).padStart(4, "0")}`,
            onclick: (ev: MouseEvent) => {
              const on = this.selected.has(e.name);
              if (!ev.ctrlKey && !ev.metaKey) this.selected.clear();
              if (on && (ev.ctrlKey || ev.metaKey)) this.selected.delete(e.name);
              else this.selected.add(e.name);
              this.list.querySelectorAll(".file").forEach((el, i) =>
                el.classList.toggle("selected", this.selected.has(this.entries[i]?.name)),
              );
            },
            ondblclick: () => this.openEntry(e),
            oncontextmenu: (ev: MouseEvent) => {
              ev.preventDefault();
              if (!this.selected.has(e.name)) {
                this.selected = new Set([e.name]);
                this.draw();
              }
              this.menu(ev.clientX, ev.clientY);
            },
          },
          icon(e.dir ? "folder" : "file"),
          h("span", { class: "file-name" }, e.name, e.link && h("small", {}, " ↗")),
          h("span", { class: "muted" }, e.dir ? "" : formatBytes(e.size)),
        );
      }),
      !this.entries.length && this.path && h("p", { class: "empty-note" }, L("Klasör boş.", "This folder is empty.")),
    );
  }

  private onKey(e: KeyboardEvent) {
    const one = this.picked()[0];
    if (e.key === "Backspace") void this.load(parentPath(this.path));
    else if (e.key === "Enter" && one) this.openEntry(one);
    else if (e.key === "Delete" && one) void this.remove();
    else if (e.key === "F2" && one) void this.rename(one);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const i = this.entries.findIndex((x) => x.name === one?.name);
      const next = this.entries[Math.max(0, Math.min(this.entries.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
      if (next) this.selected = new Set([next.name]);
      this.draw();
      this.list.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
    } else return;
    e.preventDefault();
  }

  private picked() {
    return this.entries.filter((e) => this.selected.has(e.name));
  }

  private openEntry(e: RemoteEntry) {
    if (e.dir) void this.load(joinPath(this.path, e.name));
    else void this.edit(e);
  }

  private menu(x: number, y: number) {
    const items = this.picked();
    const one = items.length === 1 ? items[0] : null;
    const list: MenuItem[] = [];
    if (items.length) {
      if (one) list.push({ label: one.dir ? L("Aç", "Open") : L("Düzenle", "Edit"), icon: one.dir ? "folder" : "edit", run: () => this.openEntry(one) });
      list.push({ label: L("İndir", "Download"), icon: "download", run: () => void this.download(items) });
      if (one) {
        list.push({ label: L("Yeniden adlandır", "Rename"), hint: "F2", run: () => void this.rename(one) });
        list.push({ label: L("Yolu kopyala", "Copy path"), run: () => void writeText(joinPath(this.path, one.name)) });
      }
      list.push("separator", { label: L("Sil", "Delete"), icon: "trash", danger: true, run: () => void this.remove() });
    } else {
      list.push(
        { label: L("Dosya yükle", "Upload files"), icon: "upload", run: () => void this.pickUpload() },
        { label: L("Yeni klasör", "New folder"), icon: "folder", run: () => void this.mkdir() },
      );
    }
    popupMenu(x, y, list);
  }

  /** Hata gösterir, sonunda (aynı klasör hâlâ açıksa) listeyi yeniler. */
  private async change(run: (id: number) => Promise<unknown>) {
    const id = this.session;
    const path = this.path;
    if (id === null) return;
    try {
      await run(id);
    } catch (e) {
      toast(errorText(e), "error");
    }
    if (id === this.session && path === this.path) await this.load(path);
  }

  private async mkdir() {
    const dir = this.path;
    const name = await askText(L("Yeni klasör", "New folder"), L("Klasör adı", "Folder name"), "", L("Oluştur", "Create"));
    if (name) await this.change((id) => api.sftpMkdir(id, joinPath(dir, name)));
  }

  private async rename(e: RemoteEntry) {
    const dir = this.path;
    const name = await askText(L("Yeniden adlandır", "Rename"), L("Yeni ad", "New name"), e.name);
    if (name && name !== e.name) await this.change((id) => api.sftpRename(id, joinPath(dir, e.name), joinPath(dir, name)));
  }

  private async remove() {
    const items = this.picked();
    const { path, session, pane } = this;
    if (!items.length || session === null) return;
    const ok = await ask(
      L("Sunucudan silinsin mi?", "Delete from the server?"),
      L(`${pane?.title}: ${items.length} öğe kalıcı olarak silinecek. Klasörlerin içeriği de silinir.`,
        `${pane?.title}: ${items.length} item(s) will be permanently deleted, including folder contents.`),
      L("Kalıcı olarak sil", "Delete permanently"),
      items.slice(0, 12).map((e) => joinPath(path, e.name)).join("\n") + (items.length > 12 ? "\n…" : ""),
      true,
    );
    // Onay beklerken başka sunucuya geçildiyse silme.
    if (!ok || session !== this.session) return;
    await this.change(async (id) => {
      for (const e of items) await api.sftpDelete(id, joinPath(path, e.name));
    });
  }

  // ---- Aktarım ----

  private async download(items: RemoteEntry[]) {
    const { path, session } = this;
    if (session === null) return;
    const dest = await api.pickFolder();
    if (!dest) return;
    const paths = items.map((e) => joinPath(path, e.name));
    await this.track(L("İndiriliyor", "Downloading"), L("İndirildi", "Downloaded"), (job, on) =>
      api.sftpDownload(session, job, paths, dest, on),
    );
  }

  private async pickUpload() {
    const { session, path } = this;
    const files = await api.pickFiles();
    if (files.length && session !== null && session === this.session) await this.upload(files, path);
  }

  private async upload(locals: string[], dest: string) {
    const session = this.session;
    if (session === null) return;
    const names = locals.map((p) => p.split(/[\\/]/).pop() ?? p);
    const existing = dest === this.path ? this.entries.filter((e) => names.includes(e.name)) : [];
    if (existing.length) {
      const ok = await ask(
        L("Var olanların üstüne yazılsın mı?", "Overwrite existing items?"),
        L("Aynı adlı dosyalar değiştirilecek, klasörler birleştirilecek.", "Files with the same name will be replaced, and folders will be merged."),
        L("Üstüne yaz", "Overwrite"),
        existing.map((e) => e.name).join("\n"),
        true,
      );
      if (!ok) return;
    }
    await this.track(L("Yükleniyor", "Uploading"), L("Yüklendi", "Uploaded"), (job, on) =>
      api.sftpUpload(session, job, locals, dest, on),
    );
    if (session === this.session && dest === this.path) await this.load(dest);
  }

  private async track(
    doing: string,
    done: string,
    start: (job: number, on: (e: TransferEvent) => void) => Promise<void>,
  ) {
    const job = ++jobs;
    const label = h("span", { class: "transfer-name" }, doing);
    const bar = h("progress", { max: "1", "aria-label": doing });
    const cancel = iconButton("close", L("Aktarımı iptal et", "Cancel transfer"), () => void api.cancelTransfer(job));
    const row = h("div", { class: "transfer" }, label, cancel, bar);
    this.transfers.append(row);
    let error: string | null = null;
    try {
      await start(job, (e) => {
        if (e.type === "update") {
          label.textContent = `${doing}: ${e.file} (${formatBytes(e.done)} / ${formatBytes(e.total)})`;
          if (e.total) bar.value = e.done / e.total;
        } else if (e.type === "failed") error = e.error;
      });
    } catch (e) {
      error = errorText(e);
    }
    row.remove();
    if (error === null) toast(done);
    else toast(error, "error");
  }

  private listenForDrops() {
    // Dosya yollarını işletim sistemi verir; sürükleme yalnızca bu panelin üstünde geçerlidir.
    void getCurrentWebview().onDragDropEvent(({ payload: e }) => {
      const over = e.type === "leave" ? false : this.isOver(e.position.x, e.position.y);
      this.list.classList.toggle("drop", over && e.type !== "drop");
      if (e.type === "drop" && over && e.paths.length) void this.upload(e.paths, this.path);
    });
  }

  private isOver(x: number, y: number): boolean {
    if (this.session === null || !this.visible || !this.path || document.querySelector(".backdrop")) return false;
    const r = this.list.getBoundingClientRect();
    // Konum fiziksel piksel olarak gelir.
    const px = x / devicePixelRatio;
    const py = y / devicePixelRatio;
    return px >= r.left && px <= r.right && py >= r.top && py <= r.bottom;
  }

  // ---- Metin düzenleyici ----

  private async edit(e: RemoteEntry) {
    const { session, pane } = this;
    if (session === null) return;
    const path = joinPath(this.path, e.name);
    let file;
    try {
      file = await api.sftpRead(session, path);
    } catch (err) {
      return toast(errorText(err), "error");
    }
    if (session !== this.session) return;
    let { modified } = file;
    let saved = file.text.replace(/\r\n/g, "\n");
    // textarea satır sonlarını \n yapar; dosyanın biçimini koru.
    const crlf = file.text.includes("\r\n");
    const area = h("textarea", { class: "editor mono", spellcheck: "false", "aria-label": path });
    area.value = saved;
    const error = h("p", { class: "form-error", role: "alert" });
    const save = h("button", { class: "btn primary", type: "button", onclick: () => void write() }, L("Kaydet", "Save"));
    const write = () =>
      busy(
        save,
        async () => {
          const text = area.value;
          error.textContent = "";
          modified = await api.sftpWrite(session, path, crlf ? text.replace(/\n/g, "\r\n") : text, modified);
          saved = text;
          toast(L("Kaydedildi", "Saved"));
        },
        (m) => (error.textContent = m),
      );
    let closing = false;
    const open = () => {
      const { body, close } = modal(`${pane?.title}: ${path}`, "editor-modal", async () => {
        if (closing || area.value === saved) return;
        const discard = await ask(
          L("Değişiklikler silinsin mi?", "Discard changes?"),
          L("Kaydedilmemiş değişiklikler var.", "You have unsaved changes."),
          L("Değişiklikleri sil", "Discard changes"),
          undefined,
          true,
        );
        if (!discard && session === this.session) open();
      });
      fill(
        body,
        area,
        error,
        h(
          "div",
          { class: "row end gap-top" },
          h("button", { class: "btn", type: "button", onclick: close }, L("Kapat", "Close")),
          save,
        ),
      );
      area.focus();
    };
    area.addEventListener("keydown", (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.code === "KeyS") {
        ev.preventDefault();
        void write();
      } else if (ev.key === "Tab" && !ev.shiftKey) {
        ev.preventDefault();
        ev.stopPropagation();
        area.setRangeText("\t", area.selectionStart, area.selectionEnd, "end");
      }
    });
    this.discardEditor = () => (closing = true);
    open();
  }

  /** Kasa kilitlenirken düzenleyici yeniden açılmasın. */
  discardEditor: () => void = () => {};
}
