import type { Host, Target } from "./api";
import { ask, askText, h, icon, iconButton, popupMenu, toast } from "./dom";
import { L } from "./i18n";
import { isTerminalReport } from "./input";
import type { Action } from "./keys";
import {
  clampRatio, compute, leaf, leaves, neighbor, removeLeaf, splitLeaf,
  type Dir, type Node, type Rect, type Side,
} from "./layout";
import { Pane, type PaneHooks } from "./pane";
import type { Layout, Prefs, SavedNode } from "./prefs";

interface Tab {
  el: HTMLElement;
  tree: Node;
  panes: Map<string, Pane>;
  active: string;
  zoomed: boolean;
  broadcast: boolean;
  /** Kullanıcının verdiği ad; boşsa etkin panelin adı gösterilir. */
  name: string;
}

export interface WorkspaceHooks {
  prefs(): Prefs;
  /** Bölünecek panel için ne açılacağını sorar. */
  pick(then: (t: Target) => void): void;
  /** Panel düğme ve menülerinden gelen işlemler */
  action(a: Action): void;
  changed(): void;
  /** Kullanıcı bir sekmeye geçti ya da yeni sekme açıldı. */
  selected(): void;
  shortcut(e: KeyboardEvent): boolean;
  installKey(p: Pane, session: number): void;
}

export class Workspace {
  readonly tabbar = h("div", { class: "tabs", role: "tablist" });
  readonly el = h("main", { class: "stage" });
  /** Kart görünümündeki sunucu sayfası gibi sekmelerin üstünde açılan içerik */
  readonly overlay = h("div", { class: "stage-overlay", hidden: true });
  private tabs: Tab[] = [];
  private current: Tab | null = null;
  /** Sürüklenen sekme */
  private dragging: Tab | null = null;

  constructor(private hooks: WorkspaceHooks, private empty: HTMLElement) {
    this.el.append(empty, this.overlay);
    new ResizeObserver(() => this.layout()).observe(this.el);
  }

  get broadcasting() {
    return this.current?.broadcast ?? false;
  }

  get hasTab() {
    return this.current !== null;
  }

  get activePane(): Pane | null {
    return this.current?.panes.get(this.current.active) ?? null;
  }

  /** Etkin sekmedeki bağlı paneller */
  get connectedPanes(): Pane[] {
    return [...(this.current?.panes.values() ?? [])].filter((p) => p.state === "connected");
  }

  private get all(): Pane[] {
    return this.tabs.flatMap((t) => [...t.panes.values()]);
  }

  hasSessions() {
    return this.all.some((p) => p.state !== "closed");
  }

  /** Sunucu kimliği -> bağlı oturum sayısı */
  live(): Map<string, number> {
    const out = new Map<string, number>();
    for (const p of this.all)
      if (p.target.kind === "ssh" && p.state === "connected")
        out.set(p.target.host.id, (out.get(p.target.host.id) ?? 0) + 1);
    return out;
  }

  /** Sunucu kaydı değişince açık panellerin renk, ad ve ayarları yeni kayıttan okunur. */
  updateHosts(hosts: Host[]) {
    for (const p of this.all) {
      if (p.target.kind !== "ssh") continue;
      const id = p.target.host.id;
      const host = hosts.find((x) => x.id === id);
      if (host) Object.assign(p.target.host, host);
    }
    this.applyPrefs();
  }

  applyPrefs() {
    for (const p of this.all) p.applyPrefs();
  }

  openTab(target: Target) {
    const pane = this.createPane(target);
    this.addTab(leaf(pane.id), [pane]);
    pane.focus();
  }

  private addTab(tree: Node, panes: Pane[], mount = true) {
    const tab: Tab = {
      el: h("div", { class: "tab-view" }),
      tree,
      panes: new Map(panes.map((p) => [p.id, p])),
      active: panes[0].id,
      zoomed: false,
      broadcast: false,
      name: "",
    };
    this.tabs.push(tab);
    this.el.append(tab.el);
    tab.el.append(...panes.map((p) => p.el));
    this.select(tab);
    if (mount) for (const p of panes) p.mount();
  }

  /** Etkin panelin yanına açar; açık sekme yoksa yeni sekme oluşturur. */
  openSplit(target: Target, dir: Dir, from?: Pane) {
    const tab = (from && this.tabOf(from)) ?? this.current;
    if (!tab) return this.openTab(target);
    const pane = this.createPane(target);
    tab.zoomed = false;
    tab.tree = splitLeaf(tab.tree, from?.id ?? tab.active, dir, pane.id);
    tab.panes.set(pane.id, pane);
    tab.el.append(pane.el);
    tab.active = pane.id;
    if (tab.broadcast && pane.production) {
      tab.broadcast = false;
      toast(L("Üretim sunucusu eklendiği için yayın kapatıldı", "Broadcast was turned off because a production host was added"));
    }
    this.select(tab);
    pane.mount();
    pane.focus();
  }

  split(dir: Dir, from?: Pane) {
    if (!from && !this.current) return;
    this.hooks.pick((t) => this.openSplit(t, dir, from));
  }

  // ---- Kayıtlı düzenler ----

  snapshot(): SavedNode[] {
    const save = (tab: Tab, n: Node): SavedNode | null => {
      if (n.t === "split") {
        const a = save(tab, n.a);
        const b = save(tab, n.b);
        return a && b ? { t: "split", dir: n.dir, ratio: n.ratio, a, b } : (a ?? b);
      }
      const target = tab.panes.get(n.id)?.target;
      if (target?.kind === "ssh") return { t: "leaf", target: { kind: "ssh", hostId: target.host.id } };
      // Pod, node ve container oturumları geçicidir, kaydedilmez.
      return target?.kind === "local" ? { t: "leaf", target: { kind: "local" } } : null;
    };
    return this.tabs.map((t) => save(t, t.tree)).filter((n) => n !== null);
  }

  restore(layout: Layout, hosts: Host[]) {
    let missing = 0;
    for (const saved of layout.tabs) {
      const panes: Pane[] = [];
      const build = (n: SavedNode): Node | null => {
        if (n.t === "split") {
          const a = build(n.a);
          const b = build(n.b);
          return a && b ? { t: "split", dir: n.dir, ratio: n.ratio, a, b } : (a ?? b);
        }
        const saved = n.target;
        const host = saved.kind === "ssh" ? hosts.find((x) => x.id === saved.hostId) : undefined;
        if (saved.kind === "ssh" && !host) {
          missing++;
          return null;
        }
        const pane = this.createPane(host ? { kind: "ssh", host } : { kind: "local" });
        panes.push(pane);
        return leaf(pane.id);
      };
      const tree = build(saved);
      if (tree) this.addTab(tree, panes);
    }
    if (missing) toast(L(`${missing} sunucu silindiği için açılmadı`, `${missing} deleted host(s) were skipped`));
    this.focus();
  }

  private createPane(target: Target): Pane {
    const hooks: PaneHooks = {
      prefs: this.hooks.prefs,
      focus: (p) => this.activate(p),
      input: (p, d) => this.input(p, d),
      targets: (p) => this.targets(p),
      action: (a, p) => {
        this.activate(p);
        if (a === "closePane") void this.closePane(p);
        else this.hooks.action(a);
      },
      changed: () => this.refresh(),
      shortcut: this.hooks.shortcut,
      toTab: (p) => this.toTab(p),
      installKey: (p, s) => this.hooks.installKey(p, s),
    };
    // Aynı sunucunun panelleri kaydı paylaşmasın.
    return new Pane(target.kind === "ssh" ? { kind: "ssh", host: { ...target.host } } : target, hooks);
  }

  /** Paneli bulunduğu sekmeden çıkarıp kendi sekmesine taşır; oturum kesilmez. */
  toTab(p: Pane) {
    const from = this.tabOf(p);
    if (!from) return;
    if (from.panes.size === 1) {
      toast(L("Panel zaten kendi sekmesinde", "This pane already has its own tab"));
      return;
    }
    from.tree = removeLeaf(from.tree, p.id) ?? from.tree;
    from.panes.delete(p.id);
    if (from.active === p.id) from.active = leaves(from.tree)[0];
    from.zoomed = false;
    this.addTab(leaf(p.id), [p], false);
    p.focus();
  }

  private async renameTab(tab: Tab) {
    const name = await askText(L("Sekmeye ad ver", "Rename tab"), L("Ad (boş: panelin adı)", "Name (empty: the pane's name)"), tab.name);
    if (name === null) return;
    tab.name = name.trim().slice(0, 60);
    this.refresh();
    this.focus();
  }

  private moveTab(tab: Tab, to: number) {
    const from = this.tabs.indexOf(tab);
    if (from < 0 || from === to) return;
    this.tabs.splice(from, 1);
    this.tabs.splice(Math.max(0, Math.min(to, this.tabs.length)), 0, tab);
    this.refresh();
  }

  private tabOf(p: Pane) {
    return this.tabs.find((t) => t.panes.has(p.id));
  }

  private targets(from: Pane): Pane[] {
    const tab = this.tabOf(from);
    // Yayın dışı panele yazılan yalnızca o panele gider.
    if (!tab?.broadcast || from.muted) return [from];
    return [...tab.panes.values()].filter((p) => !p.muted && (p === from || p.state === "connected"));
  }

  private input(from: Pane, data: string) {
    // Terminalin otomatik yanıtları yalnızca soran oturuma gider.
    if (isTerminalReport(data)) return from.send(data);
    for (const p of this.targets(from)) p.send(data);
  }

  private activate(p: Pane) {
    const tab = this.tabOf(p);
    if (!tab || tab.active === p.id) return;
    tab.active = p.id;
    this.refresh();
  }

  private select(tab: Tab) {
    this.current = tab;
    this.hooks.selected();
    for (const t of this.tabs) t.el.hidden = t !== tab;
    this.layout();
    this.refresh();
  }

  /** Birden çok oturum veya temizlenmesi gereken bir debug pod'u varsa sorar. */
  private async confirmClose(panes: Pane[]): Promise<boolean> {
    const open = panes.filter((p) => p.state === "connected");
    const debug = open.some((p) => p.target.kind === "oc" && p.target.oc.op === "debug");
    if (!debug && open.length < 2) return true;
    return ask(
      L("Kapatılsın mı?", "Close?"),
      debug
        ? L("oc debug oturumu açık. Doğrudan kapatırsan yetkili debug pod'u cluster'da kalabilir. Önce pod silinene kadar exit yaz.",
            "An oc debug session is open. Closing it directly may leave the privileged debug pod in the cluster. Type exit until the pod is removed first.")
        : L(`${open.length} açık oturum kapanacak.`, `${open.length} open sessions will be closed.`),
      debug ? L("Yine de kapat", "Close anyway") : L("Kapat", "Close"),
      undefined,
      true,
    );
  }

  async closePane(p?: Pane) {
    const pane = p ?? this.activePane;
    if (!pane || !(await this.confirmClose([pane]))) return;
    const tab = this.tabOf(pane);
    if (!tab) return;
    const next = removeLeaf(tab.tree, pane.id);
    tab.panes.delete(pane.id);
    pane.dispose();
    if (!next) return this.dropTab(tab);
    tab.tree = next;
    tab.zoomed = false;
    if (!tab.panes.has(tab.active)) tab.active = leaves(next)[0];
    if (tab.panes.size < 2) tab.broadcast = false;
    this.layout();
    this.refresh();
    if (tab === this.current) this.focus();
  }

  private async closeTab(tab: Tab) {
    if (!(await this.confirmClose([...tab.panes.values()])) || !this.tabs.includes(tab)) return;
    for (const p of tab.panes.values()) p.dispose();
    tab.panes.clear();
    this.dropTab(tab);
  }

  private dropTab(tab: Tab) {
    const i = this.tabs.indexOf(tab);
    this.tabs.splice(i, 1);
    tab.el.remove();
    if (this.current === tab) {
      this.current = null;
      const next = this.tabs[Math.min(i, this.tabs.length - 1)];
      if (next) {
        this.select(next);
        this.focus();
      }
    }
    this.refresh();
  }

  cycle(step: number) {
    if (!this.current || this.tabs.length < 2) return;
    const i = this.tabs.indexOf(this.current) + step + this.tabs.length;
    this.select(this.tabs[i % this.tabs.length]);
    this.focus();
  }

  move(side: Side) {
    const tab = this.current;
    if (!tab || tab.zoomed) return;
    const id = neighbor(compute(tab.tree, this.area()).panes, tab.active, side);
    if (!id) return;
    tab.active = id;
    this.refresh();
    this.focus();
  }

  toggleZoom() {
    const tab = this.current;
    if (!tab || tab.panes.size < 2) return;
    tab.zoomed = !tab.zoomed;
    this.layout();
    this.refresh();
    this.focus();
  }

  async toggleBroadcast() {
    const tab = this.current;
    if (!tab || tab.panes.size < 2) return;
    const prod = [...tab.panes.values()].filter((p) => p.production && !p.muted);
    if (!tab.broadcast && prod.length) {
      const ok = await ask(
        L("Üretim sunucularına da yazılsın mı?", "Type in production hosts too?"),
        L("Yazdığın her şey şu üretim sunucularına da gidecek:", "Everything you type will also go to these production hosts:"),
        L("Yayını aç", "Turn on broadcast"),
        prod.map((p) => p.title).join("\n"),
        true,
      );
      if (!ok || !this.tabs.includes(tab)) return this.focus();
    }
    tab.broadcast = !tab.broadcast;
    this.refresh();
    this.focus();
  }

  canBroadcast() {
    return (this.current?.panes.size ?? 0) > 1;
  }

  focus() {
    this.activePane?.focus();
  }

  private area(): Rect {
    return { x: 0, y: 0, w: this.el.clientWidth, h: this.el.clientHeight };
  }

  private layout() {
    const tab = this.current;
    if (!tab) return;
    const area = this.area();
    const { panes, dividers } = compute(tab.tree, area);
    tab.el.querySelectorAll(".divider").forEach((d) => d.remove());
    for (const [id, rect] of panes) {
      const pane = tab.panes.get(id);
      if (!pane) continue;
      const hidden = tab.zoomed && id !== tab.active;
      pane.el.hidden = hidden;
      if (!hidden) pane.place(tab.zoomed ? area : rect);
    }
    if (tab.zoomed) return;
    for (const d of dividers) {
      const { x, y, w, h: height } = d.rect;
      const row = d.split.dir === "row";
      tab.el.append(
        h("div", {
          class: `divider ${d.split.dir}`,
          style: `left:${x}px;top:${y}px;width:${w}px;height:${height}px`,
          ondblclick: () => {
            d.split.ratio = 0.5;
            this.layout();
          },
          onpointerdown: (e: PointerEvent) => {
            e.preventDefault();
            const box = this.el.getBoundingClientRect();
            document.body.classList.add(row ? "drag-row" : "drag-col");
            let frame = 0;
            // Sürükleme sırasında ayraç yeniden çizilir; olaylar bu yüzden window'a bağlı.
            const move = (m: PointerEvent) => {
              d.split.ratio = clampRatio(
                row ? (m.clientX - box.left - d.area.x) / d.area.w : (m.clientY - box.top - d.area.y) / d.area.h,
              );
              frame ||= requestAnimationFrame(() => {
                frame = 0;
                this.layout();
              });
            };
            const up = () => {
              window.removeEventListener("pointermove", move);
              window.removeEventListener("pointerup", up);
              window.removeEventListener("pointercancel", up);
              document.body.classList.remove("drag-row", "drag-col");
              this.focus();
            };
            window.addEventListener("pointermove", move);
            window.addEventListener("pointerup", up);
            window.addEventListener("pointercancel", up);
          },
        }),
      );
    }
  }

  private refresh() {
    this.empty.hidden = this.tabs.length > 0;
    for (const t of this.tabs) {
      t.el.classList.toggle("broadcast", t.broadcast);
      t.el.classList.toggle("single", t.panes.size === 1);
      for (const p of t.panes.values()) p.el.classList.toggle("active", p.id === t.active);
    }
    this.tabbar.replaceChildren(
      ...this.tabs.map((t) => {
        const p = t.panes.get(t.active);
        const tab = h(
          "div",
          {
            class: `tab ${t === this.current ? "active" : ""}`,
            role: "tab",
            "aria-selected": String(t === this.current),
            "data-state": p?.state,
            draggable: "true",
            title: L("Çift tık: ad ver. Sürükle: sırala.", "Double-click: rename. Drag: reorder."),
            ondragstart: (e: DragEvent) => {
              this.dragging = t;
              e.dataTransfer?.setData("text/plain", "");
              if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
            },
            ondragend: () => (this.dragging = null),
            ondragover: (e: DragEvent) => {
              if (!this.dragging) return;
              e.preventDefault();
              if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
            },
            ondrop: (e: DragEvent) => {
              e.preventDefault();
              const dragged = this.dragging;
              this.dragging = null;
              if (!dragged || dragged === t) return;
              const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
              const after = e.clientX > box.left + box.width / 2;
              const others = this.tabs.filter((x) => x !== dragged);
              this.moveTab(dragged, others.indexOf(t) + (after ? 1 : 0));
            },
            ondblclick: (e: MouseEvent) => {
              if (!(e.target as Element).closest("button")) void this.renameTab(t);
            },
            oncontextmenu: (e: MouseEvent) => {
              e.preventDefault();
              popupMenu(e.clientX, e.clientY, [
                { label: L("Ad ver…", "Rename…"), run: () => void this.renameTab(t) },
                { label: L("Sekmeyi kapat", "Close tab"), icon: "close", run: () => void this.closeTab(t) },
              ]);
            },
            onmousedown: (e: MouseEvent) => {
              if (e.button === 1) {
                e.preventDefault();
                void this.closeTab(t);
              } else if (e.button === 0 && !(e.target as Element).closest("button")) {
                e.preventDefault();
                this.select(t);
                this.focus();
              }
            },
          },
          h("span", { class: "pane-dot" }),
          h("span", { class: "tab-title" }, t.name || (p?.title ?? "")),
          t.panes.size > 1 && h("span", { class: "count" }, String(t.panes.size)),
          t.broadcast && icon("broadcast"),
          iconButton("close", L("Sekmeyi kapat", "Close tab"), () => void this.closeTab(t)),
        );
        if (p) tab.style.setProperty("--host", p.el.style.getPropertyValue("--host"));
        return tab;
      }),
    );
    this.hooks.changed();
  }
}
