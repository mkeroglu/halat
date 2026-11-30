import type { Target } from "./api";
import { h, icon, iconButton } from "./dom";
import { isTerminalReport } from "./input";
import {
  clampRatio, compute, leaf, leaves, neighbor, removeLeaf, splitLeaf,
  type Dir, type Node, type Rect, type Side,
} from "./layout";
import { Pane, type PaneHooks } from "./pane";

interface Tab {
  el: HTMLElement;
  tree: Node;
  panes: Map<string, Pane>;
  active: string;
  zoomed: boolean;
  broadcast: boolean;
}

export interface WorkspaceHooks {
  /** Bölünecek panel için ne açılacağını sorar. */
  pick(then: (t: Target) => void): void;
  changed(): void;
  shortcut(e: KeyboardEvent): boolean;
}

export class Workspace {
  readonly tabbar = h("div", { class: "tabs", role: "tablist" });
  readonly el = h("main", { class: "stage" });
  fontSize = 14;
  private tabs: Tab[] = [];
  private current: Tab | null = null;
  private empty: HTMLElement;

  constructor(private hooks: WorkspaceHooks, empty: HTMLElement) {
    this.empty = empty;
    this.el.append(empty);
    new ResizeObserver(() => this.layout()).observe(this.el);
  }

  get broadcasting() {
    return this.current?.broadcast ?? false;
  }

  get hasTab() {
    return this.current !== null;
  }

  /** Sunucu kimliği -> bağlı oturum sayısı */
  live(): Map<string, number> {
    const out = new Map<string, number>();
    for (const t of this.tabs)
      for (const p of t.panes.values())
        if (p.target.kind === "ssh" && p.state === "connected")
          out.set(p.target.host.id, (out.get(p.target.host.id) ?? 0) + 1);
    return out;
  }

  openTab(target: Target) {
    const pane = this.createPane(target);
    const tab: Tab = {
      el: h("div", { class: "tab-view" }),
      tree: leaf(pane.id),
      panes: new Map([[pane.id, pane]]),
      active: pane.id,
      zoomed: false,
      broadcast: false,
    };
    this.tabs.push(tab);
    this.el.append(tab.el);
    tab.el.append(pane.el);
    this.select(tab);
    pane.mount();
    pane.focus();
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
    this.select(tab);
    pane.mount();
    pane.focus();
  }

  split(dir: Dir, from?: Pane) {
    if (!from && !this.current) return;
    this.hooks.pick((t) => this.openSplit(t, dir, from));
  }

  private createPane(target: Target): Pane {
    const hooks: PaneHooks = {
      focus: (p) => this.activate(p),
      input: (p, d) => this.input(p, d),
      close: (p) => this.closePane(p),
      split: (p, dir) => this.split(dir, p),
      zoom: (p) => {
        this.activate(p);
        this.toggleZoom();
      },
      changed: () => this.refresh(),
      shortcut: this.hooks.shortcut,
    };
    return new Pane(target, this.fontSize, hooks);
  }

  private tabOf(p: Pane) {
    return this.tabs.find((t) => t.panes.has(p.id));
  }

  private input(from: Pane, data: string) {
    const tab = this.tabOf(from);
    // Terminalin otomatik yanıtları yalnızca soran oturuma gider.
    if (!tab?.broadcast || isTerminalReport(data)) return from.send(data);
    for (const p of tab.panes.values()) p.send(data);
  }

  private activate(p: Pane) {
    const tab = this.tabOf(p);
    if (!tab || tab.active === p.id) return;
    tab.active = p.id;
    this.refresh();
  }

  private select(tab: Tab) {
    this.current = tab;
    for (const t of this.tabs) t.el.hidden = t !== tab;
    this.layout();
    this.refresh();
  }

  closePane(p?: Pane) {
    const pane = p ?? this.current?.panes.get(this.current.active);
    const tab = pane && this.tabOf(pane);
    if (!pane || !tab) return;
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

  private closeTab(tab: Tab) {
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

  toggleBroadcast() {
    const tab = this.current;
    if (!tab || tab.panes.size < 2) return;
    tab.broadcast = !tab.broadcast;
    this.refresh();
    this.focus();
  }

  canBroadcast() {
    return (this.current?.panes.size ?? 0) > 1;
  }

  setFontSize(n: number) {
    this.fontSize = n;
    for (const t of this.tabs) for (const p of t.panes.values()) p.setFontSize(n);
  }

  focus() {
    this.current?.panes.get(this.current.active)?.focus();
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
            onmousedown: (e: MouseEvent) => {
              if (e.button === 1) {
                e.preventDefault();
                this.closeTab(t);
              } else if (e.button === 0 && !(e.target as Element).closest("button")) {
                e.preventDefault();
                this.select(t);
                this.focus();
              }
            },
          },
          h("span", { class: "pane-dot" }),
          h("span", { class: "tab-title" }, p?.title ?? ""),
          t.panes.size > 1 && h("span", { class: "count" }, String(t.panes.size)),
          t.broadcast && icon("broadcast"),
          iconButton("close", "Sekmeyi kapat", () => this.closeTab(t)),
        );
        if (p) tab.style.setProperty("--host", p.el.style.getPropertyValue("--host"));
        return tab;
      }),
    );
    this.hooks.changed();
  }
}
