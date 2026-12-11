// Yerel Docker veya Podman container'larında kabuk açma.
import { api, type Container, type Target } from "./api";
import { check, errorText, field, fill, h, icon, modal, select } from "./dom";
import { L } from "./i18n";
import { matches } from "./input";

export function dockerDialog(open: (t: Target) => void) {
  const { body, close } = modal("Docker / Podman", "wide");
  const error = h("p", { class: "form-error", role: "alert" });
  const results = h("div", { class: "results tall" });
  const engine = h("p", { class: "hint" });
  const filter = h("input", {
    type: "text",
    spellcheck: "false",
    autocomplete: "off",
    oninput: () => draw(),
    // Enter, eşleşen ilk çalışan container'ı açar.
    onkeydown: (e: KeyboardEvent) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      results.querySelector<HTMLButtonElement>("button.result:not(:disabled)")?.click();
    },
  });
  const all = check(L("Durmuş container'ları da göster", "Show stopped containers"), false);
  const root = check(L("root olarak aç", "Open as root"), false);
  const shell = select(
    [["", L("Otomatik (bash, yoksa sh)", "Automatic (bash, otherwise sh)")], ["bash", "bash"], ["sh", "sh"], ["ash", "ash"], ["zsh", "zsh"]],
    "",
  );
  let containers: Container[] = [];
  let seq = 0;

  const draw = () => {
    const shown = containers.filter((c) => matches(filter.value, [c.name, c.image, c.id.slice(0, 12)]));
    fill(
      results,
      ...shown.map((c) => {
        const running = c.state === "running";
        return h(
          "button",
          {
            type: "button",
            class: "result",
            disabled: !running,
            title: running ? c.status : L("Container çalışmıyor", "The container is not running"),
            onclick: () => {
              close();
              open({
                kind: "docker",
                docker: { container: c.id, name: c.name || c.id.slice(0, 12), image: c.image, shell: shell.value, root: root.input.checked },
              });
            },
          },
          icon("container"),
          h("strong", {}, c.name || c.id.slice(0, 12)),
          h("span", { class: "muted mono" }, c.image),
          h("span", { class: `chip ${running ? "ok" : ""}` }, c.status),
        );
      }),
      !shown.length && h("p", { class: "hint" }, containers.length
        ? L("Eşleşen container yok.", "No matching containers.")
        : L("Çalışan container yok.", "No running containers.")),
    );
  };

  const load = async () => {
    const mine = ++seq;
    error.textContent = "";
    fill(results, h("p", { class: "hint" }, L("Yükleniyor", "Loading")));
    try {
      const r = await api.dockerList(all.input.checked);
      if (mine !== seq) return;
      containers = r.containers.sort((a, b) => Number(b.state === "running") - Number(a.state === "running") || a.name.localeCompare(b.name));
      engine.textContent = r.engine === "podman"
        ? L("Podman kullanılıyor.", "Using Podman.")
        : L("Docker kullanılıyor.", "Using Docker.");
      draw();
    } catch (e) {
      if (mine !== seq) return;
      results.replaceChildren();
      error.textContent = errorText(e);
    }
  };
  all.input.addEventListener("change", () => void load());

  body.append(
    field(L("Ara", "Search"), filter),
    h("div", { class: "grid" },
      h("div", { class: "span-3" }, field(L("Kabuk", "Shell"), shell)),
      h("div", { class: "span-3 checks" }, root.el, all.el)),
    engine,
    error,
    results,
  );
  void load();
  filter.focus();
}
