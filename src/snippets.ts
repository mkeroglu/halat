// Sık kullanılan komutlar. {{değişken}} alanları çalıştırmadan önce sorulur.
import { ask, field, fill, h, iconButton, modal, toast } from "./dom";
import { L } from "./i18n";
import { fillSnippet, matches, snippetVariables } from "./input";
import type { Pane } from "./pane";
import type { Prefs, Snippet } from "./prefs";

export interface SnippetHooks {
  prefs(): Prefs;
  save(change: (p: Prefs) => void): Promise<void>;
  active(): Pane | null;
  connected(): Pane[];
}

export class SnippetsPanel {
  readonly el = h("div", { class: "tool" });
  private list = h("div", { class: "tool-list" });
  private filter = h("input", {
    type: "text",
    placeholder: L("Snippet ara", "Search snippets"),
    "aria-label": L("Snippet ara", "Search snippets"),
    spellcheck: "false",
    oninput: () => this.draw(),
  });

  constructor(private hooks: SnippetHooks) {
    const add = iconButton("plus", L("Snippet ekle", "Add snippet"), () => this.edit(null));
    this.el.append(h("div", { class: "tool-bar" }, this.filter, add), this.list);
  }

  draw() {
    const all = this.hooks.prefs().snippets;
    const shown = all.filter((s) => matches(this.filter.value, [s.name, s.command]));
    fill(
      this.list,
      ...shown.map((s) =>
        h(
          "div",
          { class: "tool-row" },
          h("div", { class: "tool-text" }, h("strong", {}, s.name), h("small", { class: "mono" }, s.command.split("\n")[0])),
          iconButton("play", L("Etkin panelde çalıştır", "Run in the active pane"), () => void this.run(s, false)),
          iconButton("broadcast", L("Sekmedeki tüm panellerde çalıştır", "Run in all panes of this tab"), () => void this.run(s, true)),
          iconButton("edit", L("Düzenle", "Edit"), () => this.edit(s)),
        ),
      ),
      !shown.length &&
        h("p", { class: "empty-note" }, all.length
          ? L("Eşleşen snippet yok.", "No matching snippets.")
          : L("Henüz snippet yok. Örnek: oc get pods -n {{namespace}}", "No snippets yet. Example: oc get pods -n {{namespace}}")),
    );
  }

  private async run(s: Snippet, everywhere: boolean) {
    const active = this.hooks.active();
    const panes = everywhere ? this.hooks.connected().filter((p) => !p.muted) : active?.state === "connected" ? [active] : [];
    if (!panes.length) return toast(L("Bağlı panel yok", "There is no connected pane"));
    const names = snippetVariables(s.command);
    const values = names.length ? await this.askValues(s, names) : {};
    if (!values) return;
    const command = fillSnippet(s.command, values);
    if (panes.length > 1 || panes.some((p) => p.production)) {
      const ok = await ask(
        L(`Komut ${panes.length} panelde çalıştırılsın mı?`, `Run this command in ${panes.length} pane(s)?`),
        panes.map((p) => (p.production ? `${p.title} (${L("üretim", "production")})` : p.title)).join(", "),
        L("Çalıştır", "Run"),
        command,
        panes.some((p) => p.production),
      );
      if (!ok) return;
    }
    const data = command.replace(/\r\n|\n/g, "\r").replace(/\r*$/, "\r");
    for (const p of panes) p.send(data);
    active?.focus();
  }

  private askValues(s: Snippet, names: string[]): Promise<Record<string, string> | null> {
    return new Promise((resolve) => {
      let result: Record<string, string> | null = null;
      const { body, close } = modal(s.name, "", () => resolve(result));
      const inputs = names.map(() => h("input", { type: "text", spellcheck: "false", autocomplete: "off" }));
      const values = () => Object.fromEntries(names.map((n, i) => [n, inputs[i].value]));
      const preview = h("pre", { class: "preview" });
      const update = () => (preview.textContent = fillSnippet(s.command, values()));
      inputs.forEach((i) => i.addEventListener("input", update));
      body.append(
        h(
          "form",
          {
            onsubmit: (e: Event) => {
              e.preventDefault();
              result = values();
              close();
            },
          },
          ...names.map((n, i) => field(n, inputs[i])),
          preview,
          h("div", { class: "row end gap-top" }, h("button", { class: "btn primary", type: "submit" }, L("Devam", "Continue"))),
        ),
      );
      update();
      inputs[0].focus();
    });
  }

  private edit(s: Snippet | null) {
    const { body, close } = modal(s ? L("Snippet'i düzenle", "Edit snippet") : L("Yeni snippet", "New snippet"), "wide");
    const name = h("input", { type: "text", value: s?.name ?? "", required: true, autocomplete: "off" });
    const command = h("textarea", { class: "mono", rows: "6", required: true, spellcheck: "false" });
    command.value = s?.command ?? "";
    const store = async (change: (list: Snippet[]) => Snippet[]) => {
      await this.hooks.save((p) => (p.snippets = change(p.snippets)));
      close();
      this.draw();
    };
    body.append(
      h(
        "form",
        {
          onsubmit: (e: Event) => {
            e.preventDefault();
            const next = { id: s?.id ?? crypto.randomUUID(), name: name.value.trim(), command: command.value.trim() };
            if (!next.name || !next.command) return;
            void store((list) => (s ? list.map((x) => (x.id === s.id ? next : x)) : [...list, next]));
          },
        },
        field(L("Ad", "Name"), name),
        field(L("Komut", "Command"), command, L(
          "{{namespace}} gibi alanlar çalıştırırken sorulur. Parola yazma.",
          "Fields such as {{namespace}} are asked for when you run it. Do not store passwords here.",
        )),
        h(
          "div",
          { class: "row between" },
          s
            ? h("button", {
                class: "btn danger",
                type: "button",
                onclick: () => void store((list) => list.filter((x) => x.id !== s.id)),
              }, L("Sil", "Delete"))
            : h("span"),
          h("button", { class: "btn primary", type: "submit" }, L("Kaydet", "Save")),
        ),
      ),
    );
    name.focus();
  }
}
