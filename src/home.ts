// Kart görünümü: Termius benzeri sunucu sayfası. Sunucu listesinin yerini alır.
import type { Host } from "./api";
import { fill, h, icon, iconButton, menuUnder, type IconName, type MenuItem } from "./dom";
import { L, lang } from "./i18n";
import { matches } from "./input";
import { hostColor } from "./theme";

export interface HomeHooks {
  hosts(): Host[];
  live(): Map<string, number>;
  connect(host: Host): void;
  menu(host: Host): MenuItem[];
  newHost(): void;
  importConfig(): void;
  quick: { name: string; hint: string; icon: IconName; run: () => void }[];
}

export class HomeView {
  readonly el = h("section", { class: "home", "aria-label": L("Sunucular", "Hosts") });
  private search = h("input", {
    type: "text",
    placeholder: L("Ad, adres, grup veya etiket", "Name, address, group or tag"),
    "aria-label": L("Sunucu ara", "Search hosts"),
    spellcheck: "false",
    oninput: () => this.draw(),
    onkeydown: (e: KeyboardEvent) => {
      // Enter tek sonuca doğrudan bağlanır.
      if (e.key !== "Enter") return;
      const found = this.filtered();
      if (found.length === 1) this.hooks.connect(found[0]);
    },
  });
  private body = h("div", { class: "home-body" });

  constructor(private hooks: HomeHooks) {
    this.el.append(
      h(
        "header",
        { class: "home-head" },
        h("h1", {}, L("Sunucular", "Hosts")),
        h("div", { class: "search home-search" }, icon("search"), this.search),
        h("button", { class: "btn", type: "button", onclick: () => hooks.importConfig() }, icon("file"), L("İçe aktar", "Import")),
        h("button", { class: "btn primary", type: "button", onclick: () => hooks.newHost() }, icon("plus"), L("Yeni sunucu", "New host")),
      ),
      this.body,
    );
  }

  focusSearch() {
    this.search.focus();
    this.search.select();
  }

  private filtered(): Host[] {
    const q = this.search.value;
    return this.hooks.hosts().filter((x) => matches(q, [x.name, x.address, x.user, x.group, ...x.tags]));
  }

  draw() {
    const live = this.hooks.live();
    const groups = new Map<string, Host[]>();
    for (const host of this.filtered()) groups.set(host.group, [...(groups.get(host.group) ?? []), host]);
    const names = [...groups.keys()].sort((a, b) => (a ? (b ? a.localeCompare(b, lang) : -1) : 1));
    const quick = this.search.value
      ? []
      : [h(
          "div",
          { class: "card-grid quick" },
          ...this.hooks.quick.map((q) =>
            h("button", { type: "button", class: "card quick-card", onclick: q.run },
              h("span", { class: "avatar" }, icon(q.icon)),
              h("span", { class: "card-text" }, h("strong", {}, q.name), h("small", {}, q.hint))),
          ),
        )];
    fill(
      this.body,
      ...quick,
      ...names.map((name) => {
        const list = groups.get(name)!.sort((a, b) => a.name.localeCompare(b.name, lang, { numeric: true }));
        return h(
          "section",
          {},
          h("h2", {}, name || (names.length > 1 ? L("Grupsuz", "No group") : L("Tüm sunucular", "All hosts")),
            h("span", { class: "count" }, String(list.length))),
          h("div", { class: "card-grid" }, ...list.map((host) => this.card(host, live.get(host.id) ?? 0))),
        );
      }),
      !names.length && h("div", { class: "empty-note home-empty" },
        this.hooks.hosts().length
          ? L("Eşleşen sunucu yok.", "No matching hosts.")
          : L("Henüz sunucu yok. Yeni sunucu ekle ya da ~/.ssh/config dosyanı içe aktar.", "No hosts yet. Add one or import your ~/.ssh/config.")),
    );
  }

  private card(host: Host, live: number) {
    const el = h(
      "div",
      { class: `card host-card ${live ? "live" : ""}` },
      h(
        "button",
        {
          type: "button",
          class: "card-main",
          title: `${host.user}@${host.address}:${host.port}`,
          onclick: () => this.hooks.connect(host),
        },
        h("span", { class: "avatar" }, (host.name.trim()[0] ?? "?").toLocaleUpperCase(lang)),
        h(
          "span",
          { class: "card-text" },
          h("strong", {}, host.name),
          h("small", { class: "mono" }, host.user ? `${host.user}@${host.address}` : host.address),
          host.tags.length > 0 && h("span", { class: "tags" }, ...host.tags.map((t) => h("span", { class: "chip" }, t))),
        ),
        live > 0 && h("span", { class: "count live" }, String(live)),
      ),
      iconButton("more", L(`${host.name} işlemleri`, `${host.name} actions`), (e) => menuUnder(e, this.hooks.menu(host))),
    );
    // Rengi seçilmemiş sunucu temanın vurgu rengini alır.
    if (host.color) el.style.setProperty("--host", hostColor(host.color));
    return el;
  }
}
