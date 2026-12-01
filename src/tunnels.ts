// Port yönlendirme paneli. Her tünel kendi SSH bağlantısını kullanır, terminallerden bağımsızdır.
import { api, type Host, type Tunnel } from "./api";
import { ask, busy, errorText, field, fill, h, iconButton, modal, select, segments, toast } from "./dom";
import { L } from "./i18n";
import { isPrompt, promptModal } from "./prompts";

interface Running {
  state: "connecting" | "connected" | "closed";
  text: string;
  session: number | null;
  closePrompt: (() => void) | null;
}

const KINDS: [Tunnel["kind"], string][] = [
  ["local", L("Yerel", "Local")],
  ["remote", L("Uzak", "Remote")],
  ["dynamic", "SOCKS5"],
];

export class TunnelsPanel {
  readonly el = h("div", { class: "tool" });
  private tunnels: Tunnel[] = [];
  private running = new Map<string, Running>();
  private list = h("div", { class: "tool-list" });

  constructor(private hosts: () => Host[]) {
    const add = h("button", { class: "btn small", type: "button", onclick: () => this.edit(null) }, L("Tünel ekle", "Add tunnel"));
    this.el.append(h("div", { class: "tool-bar" }, h("span", { class: "spacer" }), add), this.list);
  }

  activeCount() {
    return [...this.running.values()].filter((r) => r.state !== "closed").length;
  }

  async reload() {
    this.tunnels = await api.tunnels();
    this.draw();
  }

  clear() {
    this.tunnels = [];
    this.draw();
  }

  private describe(t: Tunnel) {
    const bind = `${t.bindAddress}:${t.bindPort}`;
    const target = `${t.targetHost}:${t.targetPort}`;
    if (t.kind === "dynamic") return `SOCKS5 ${bind}`;
    return t.kind === "local" ? `${bind} → ${target}` : `${L("sunucu", "server")} ${bind} → ${target}`;
  }

  private draw() {
    fill(
      this.list,
      ...this.tunnels.map((t) => {
        const r = this.running.get(t.id);
        const on = !!r && r.state !== "closed";
        const host = this.hosts().find((x) => x.id === t.hostId);
        return h(
          "div",
          { class: "tool-row", "data-state": r?.state ?? "idle" },
          h("span", { class: "pane-dot" }),
          h(
            "div",
            { class: "tool-text" },
            h("strong", {}, t.name),
            h("small", { class: "mono" }, this.describe(t)),
            h("small", {}, host?.name ?? "?"),
            r?.text && h("small", { class: r.state === "closed" ? "form-error" : "muted" }, r.text),
          ),
          on
            ? iconButton("stop", L("Durdur", "Stop"), () => this.stop(t.id))
            : iconButton("play", L("Başlat", "Start"), () => void this.start(t)),
          iconButton("edit", L("Düzenle", "Edit"), () => this.edit(t)),
        );
      }),
      !this.tunnels.length &&
        h("p", { class: "empty-note" }, L(
          "Henüz tünel yok. Örneğin veritabanına localhost üzerinden bağlanmak için bir yerel tünel ekle.",
          "No tunnels yet. For example, add a local tunnel to reach a database through localhost.",
        )),
    );
  }

  private async start(t: Tunnel) {
    const r: Running = { state: "connecting", text: L("Bağlanıyor", "Connecting"), session: null, closePrompt: null };
    this.running.set(t.id, r);
    this.draw();
    try {
      const id = await api.openTunnel(t.id, (e) => {
        if (isPrompt(e)) {
          if (this.running.get(t.id) !== r) void api.reply(e.promptId, null);
          else r.closePrompt = promptModal(t.name, e);
          return;
        }
        if (e.type === "status") r.text = e.text;
        else if (e.type === "connected") {
          r.state = "connected";
          r.text = "";
        } else if (e.type === "closed") {
          r.closePrompt?.();
          r.state = "closed";
          r.text = e.reason ?? "";
          r.session = null;
          if (e.reason) toast(`${t.name}: ${e.reason}`, "error");
        }
        if (this.running.get(t.id) === r) this.draw();
      });
      // Biz yanıtı beklerken durdurulmuş olabilir.
      if (this.running.get(t.id) !== r) void api.close(id);
      else if (r.state !== ("closed" as Running["state"])) r.session = id;
    } catch (e) {
      r.state = "closed";
      r.text = errorText(e);
      this.draw();
    }
  }

  private stop(id: string) {
    const r = this.running.get(id);
    this.running.delete(id);
    r?.closePrompt?.();
    if (r && r.session !== null) void api.close(r.session);
    this.draw();
  }

  private edit(t: Tunnel | null) {
    const hosts = this.hosts();
    if (!hosts.length) return toast(L("Önce bir sunucu ekle", "Add a host first"));
    const { body, close } = modal(t ? L("Tüneli düzenle", "Edit tunnel") : L("Yeni tünel", "New tunnel"), "wide");
    const error = h("p", { class: "form-error", role: "alert" });
    const text = (value: string, placeholder = "") =>
      h("input", { type: "text", value, placeholder, spellcheck: "false", autocomplete: "off" });
    const port = (value: number | undefined) =>
      h("input", { type: "number", min: "1", max: "65535", value: value || "" });
    let kind = t?.kind ?? "local";
    const name = text(t?.name ?? "", "postgres");
    const host = select(hosts.map((x) => [x.id, x.name]), t?.hostId ?? hosts[0].id);
    const bindAddress = text(t?.bindAddress ?? "127.0.0.1");
    const bindPort = port(t?.bindPort);
    const targetHost = text(t?.targetHost || "127.0.0.1");
    const targetPort = port(t?.targetPort);
    const hint = h("p", { class: "hint" });
    const warning = h("p", { class: "warn" });
    const target = h(
      "div",
      { class: "grid" },
      h("div", { class: "span-4" }, field(L("Hedef adres", "Target address"), targetHost)),
      h("div", { class: "span-2" }, field(L("Hedef port", "Target port"), targetPort)),
    );
    const update = () => {
      target.hidden = kind === "dynamic";
      hint.textContent = {
        local: L("Bu bilgisayardaki port, sunucunun ulaşabildiği hedefe bağlanır.", "A port on this computer connects to a target the server can reach."),
        remote: L("Sunucudaki port, bu bilgisayarın ulaşabildiği hedefe bağlanır.", "A port on the server connects to a target this computer can reach."),
        dynamic: L("Tarayıcı veya araçlar sunucuyu SOCKS5 vekili olarak kullanır. Alan adları sunucuda çözülür.", "Browsers and tools use the server as a SOCKS5 proxy. Names are resolved on the server."),
      }[kind];
      const local = ["127.0.0.1", "localhost", "::1"].includes(bindAddress.value.trim());
      warning.textContent = local
        ? ""
        : L("Dikkat: Ağdaki diğer cihazlar da bu porta kimlik doğrulaması olmadan bağlanabilir.",
            "Warning: other devices on the network may be able to use this port without authentication.");
    };
    bindAddress.addEventListener("input", update);
    const save = h("button", { class: "btn primary", type: "submit" }, L("Kaydet", "Save"));
    body.append(
      h(
        "form",
        {
          onsubmit: (e: Event) => {
            e.preventDefault();
            void busy(save, async () => {
              if (t && this.running.has(t.id)) this.stop(t.id);
              await api.saveTunnel({
                id: t?.id ?? "",
                name: name.value.trim() || `${kind} ${bindPort.value}`,
                hostId: host.value,
                kind,
                bindAddress: bindAddress.value.trim(),
                bindPort: Number(bindPort.value),
                targetHost: kind === "dynamic" ? "" : targetHost.value.trim(),
                targetPort: kind === "dynamic" ? 0 : Number(targetPort.value),
              });
              close();
              await this.reload();
            }, (m) => (error.textContent = m));
          },
        },
        segments(L("Tünel türü", "Tunnel type"), KINDS, kind, (k) => {
          kind = k;
          update();
        }),
        hint,
        h(
          "div",
          { class: "grid gap-top" },
          h("div", { class: "span-3" }, field(L("Ad", "Name"), name)),
          h("div", { class: "span-3" }, field(L("Sunucu", "Host"), host)),
          h("div", { class: "span-4" }, field(L("Dinleme adresi", "Listen address"), bindAddress)),
          h("div", { class: "span-2" }, field(L("Dinleme portu", "Listen port"), bindPort)),
        ),
        warning,
        target,
        error,
        h(
          "div",
          { class: "row between" },
          t
            ? h("button", {
                class: "btn danger",
                type: "button",
                onclick: async () => {
                  const ok = await ask(
                    L("Tünel silinsin mi?", "Delete this tunnel?"),
                    t.name,
                    L("Sil", "Delete"),
                    undefined,
                    true,
                  );
                  if (!ok) return;
                  this.stop(t.id);
                  try {
                    await api.deleteTunnel(t.id);
                    close();
                    await this.reload();
                  } catch (e) {
                    error.textContent = errorText(e);
                  }
                },
              }, L("Sil", "Delete"))
            : h("span"),
          save,
        ),
      ),
    );
    update();
    name.focus();
  }
}
