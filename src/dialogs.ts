import { api, hostLabel, protocolOf, type AgentStatus, type Auth, type BwItem, type Host, type Protocol, type SshConfigEntry, type Target } from "./api";
import { ask, busy, check, errorText, field, fill, h, icon, modal, refocus, segments, select, toast, type IconName } from "./dom";
import { L } from "./i18n";
import { matches } from "./input";
import { FONT_MAX, FONT_MIN, overrides as readOverrides, type Overrides, type Prefs } from "./prefs";
import { SCHEMES } from "./schemes";
import { COLORS, hostColor } from "./theme";

export const textInput = (value = "", props: Record<string, unknown> = {}) =>
  h("input", { type: "text", value, spellcheck: "false", autocomplete: "off", ...props });

const formError = (text = "") => h("p", { class: "form-error", role: "alert" }, text);

// ---- Hızlı arama ----

type Open = (t: Target, where: "tab" | "row" | "col") => void;
export interface Extra { name: string; hint: string; icon: IconName; run: () => void }
type Item = { target: Target } | { extra: Extra };

const WINDOWS = navigator.userAgent.includes("Windows");

export function palette(hosts: Host[], open: Open, extras: Extra[] | null) {
  const splitOnly = extras === null;
  const { body, close } = modal(splitOnly ? L("Yeni panelde aç", "Open in new pane") : L("Hızlı bağlan", "Quick connect"), "palette");
  let items: Item[] = [];
  let index = 0;
  const list = h("div", { class: "palette-list", role: "listbox" });
  const localName = L("Yerel terminal", "Local terminal");

  const choose = (item: Item, e: MouseEvent | KeyboardEvent) => {
    close();
    if ("extra" in item) item.extra.run();
    else open(item.target, splitOnly || !e.ctrlKey ? "tab" : e.shiftKey ? "col" : "row");
  };
  const row = (item: Item, i: number) => {
    const target = "target" in item ? item.target : null;
    const host = target?.kind === "ssh" ? target.host : null;
    const el = h(
      "div",
      {
        class: `palette-item ${i === index ? "active" : ""}`,
        role: "option",
        "aria-selected": String(i === index),
        onclick: (e: MouseEvent) => choose(item, e),
      },
      host ? h("span", { class: "dot" }) : icon("extra" in item ? item.extra.icon : "terminal"),
      h("strong", {}, "extra" in item ? item.extra.name : (host?.name ?? localName)),
      host && h("span", { class: "muted mono" }, hostLabel(host)),
      host?.group && h("span", { class: "chip" }, host.group),
      "extra" in item && h("span", { class: "muted" }, item.extra.hint),
    );
    if (host) el.style.setProperty("--host", hostColor(host.color));
    return el;
  };
  const render = () => {
    const q = input.value.trim();
    items = [
      ...hosts
        .filter((x) => matches(q, [x.name, x.address, x.user, x.group, ...x.tags]))
        .map((host): Item => ({ target: { kind: "ssh", host } })),
      ...(matches(q, ["yerel terminal local shell"]) ? [{ target: { kind: "local" } } as Item] : []),
      ...(extras ?? []).filter((x) => matches(q, [x.name, x.hint])).map((extra): Item => ({ extra })),
    ];
    index = Math.min(index, Math.max(0, items.length - 1));
    fill(list, ...items.map(row), !items.length && h("p", { class: "empty-note" }, L("Eşleşen sonuç yok.", "No matches.")));
    list.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  };
  const input = textInput("", {
    placeholder: L("Ad, adres, grup veya etiket", "Name, address, group or tag"),
    "aria-label": L("Sunucu ara", "Search hosts"),
    oninput: () => {
      index = 0;
      render();
    },
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const n = items.length || 1;
        index = (index + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
        render();
      } else if (e.key === "Enter" && items[index]) {
        e.preventDefault();
        choose(items[index], e);
      }
    },
  });
  body.append(h("div", { class: "palette-input" }, icon("search"), input), list);
  if (!splitOnly) {
    body.append(
      h(
        "footer",
        { class: "palette-help" },
        h("span", {}, h("kbd", {}, "Enter"), L(" sekme", " tab")),
        h("span", {}, h("kbd", {}, "Ctrl+Enter"), L(" sağa böl", " split right")),
        h("span", {}, h("kbd", {}, "Ctrl+Shift+Enter"), L(" aşağı böl", " split down")),
      ),
    );
  }
  render();
  input.focus();
}

// ---- Grup ve sunucu için görünüm ayarları ----

export function schemeOptions(prefs: Prefs): [string, string][] {
  return [
    ["auto", L("Arayüz temasına uy", "Match the app theme")],
    ...[...SCHEMES, ...prefs.customSchemes].map((s): [string, string] => [s.id, s.name]),
  ];
}

function overrideFields(value: Overrides, prefs: Prefs, inherit: string) {
  const scheme = select([["", inherit], ...schemeOptions(prefs)], value.scheme ?? "");
  const font = textInput(value.fontFamily, { placeholder: inherit, list: "fonts" });
  const size = h("input", { type: "number", min: FONT_MIN, max: FONT_MAX, value: value.fontSize ?? "", placeholder: inherit });
  const production = select(
    [["", inherit], ["yes", L("Evet", "Yes")], ["no", L("Hayır", "No")]],
    value.production === undefined ? "" : value.production ? "yes" : "no",
  );
  return {
    el: h(
      "div",
      { class: "grid" },
      h("div", { class: "span-3" }, field(L("Renk şeması", "Color scheme"), scheme)),
      h("div", { class: "span-3" }, field(L("Üretim sunucusu", "Production host"), production,
        L("Belirgin işaretlenir. Yayın ve snippet öncesi onay istenir.", "Clearly marked. Asks before broadcast and snippets."))),
      h("div", { class: "span-4" }, field(L("Yazı tipi", "Font"), font)),
      h("div", { class: "span-2" }, field(L("Yazı boyutu", "Font size"), size)),
    ),
    read: (): Overrides =>
      readOverrides({
        scheme: scheme.value,
        fontFamily: font.value.trim(),
        fontSize: size.value ? Number(size.value) : undefined,
        production: production.value ? production.value === "yes" : undefined,
      }),
  };
}

export function groupDialog(name: string, prefs: Prefs, save: (o: Overrides) => Promise<void>) {
  const { body, close } = modal(`${L("Grup", "Group")}: ${name}`, "wide");
  const fields = overrideFields(
    Object.hasOwn(prefs.groups, name) ? prefs.groups[name] : {}, prefs, L("Genel ayar", "Global setting"),
  );
  const error = formError();
  const btn = h("button", { class: "btn primary", type: "submit" }, L("Kaydet", "Save"));
  body.append(
    h(
      "form",
      {
        onsubmit: (e: Event) => {
          e.preventDefault();
          void busy(btn, async () => {
            await save(fields.read());
            close();
          }, (m) => (error.textContent = m));
        },
      },
      h("p", { class: "hint" }, L("Bu gruptaki sunucular için geçerlidir. Sunucunun kendi ayarı önceliklidir.", "Applies to hosts in this group. A host's own settings take priority.")),
      fields.el,
      error,
      h("div", { class: "row end" }, btn),
    ),
  );
}

// ---- Sunucu düzenleme ----

export function hostDialog(host: Host | null, all: Host[], prefs: Prefs, done: () => void) {
  const existing = host !== null && host.id !== "";
  const { body, close } = modal(existing ? L("Sunucuyu düzenle", "Edit host") : L("Yeni sunucu", "New host"), "wide");
  const error = formError();
  const name = textInput(host?.name, { placeholder: "prod-bastion" });
  const address = textInput(host?.address, { placeholder: L("10.0.0.10 veya bastion.lab", "10.0.0.10 or bastion.lab"), required: true });
  const port = h("input", { type: "number", min: "1", max: "65535", value: host?.port ?? 22, required: true });
  const user = textInput(host?.user, { placeholder: "core" });
  let proto: Protocol = protocolOf(host ?? {});
  const BAUDS = ["1200", "2400", "4800", "9600", "19200", "38400", "57600", "115200"];
  const baud = select(BAUDS.map((b): [string, string] => [b, b]), String(host?.baud || 9600));
  const devices = h("datalist", { id: "serial-ports" });
  const group = textInput(host?.group, { list: "groups", placeholder: L("Üretim", "Production") });
  const tags = textInput(host?.tags.join(", "), { placeholder: "ocp, db" });
  const groups = [...new Set(all.map((x) => x.group).filter(Boolean))];

  let color = host?.color ?? "";
  const swatches = h("div", { class: "swatches", role: "radiogroup", "aria-label": L("Renk", "Color") });
  const drawColors = () =>
    swatches.replaceChildren(
      ...Object.entries(COLORS).map(([key, c]) =>
        h("button", {
          type: "button",
          class: "swatch",
          role: "radio",
          "aria-checked": String(key === color),
          "aria-label": c.label,
          title: c.label,
          style: `--host:${c.value}`,
          onclick: () => {
            color = key;
            drawColors();
            refocus(swatches);
          },
        }),
      ),
    );
  drawColors();

  let auth: Auth = host?.auth ?? { kind: "agent" };
  const detail = h("div", { class: "auth-detail" });
  const drawAuth = () => detail.replaceChildren(authDetail(auth, (next) => (auth = next)));
  const authKinds: [Auth["kind"], string][] = [
    ["agent", "SSH agent"],
    ["bitwarden", L("Bitwarden kaydı", "Bitwarden item")],
    ["keyFile", L("Anahtar dosyası", "Key file")],
    ["password", L("Parola sor", "Ask password")],
  ];
  drawAuth();

  // Bağlantı ve görünüm
  const jump = select(
    [["", L("Doğrudan bağlan", "Connect directly")],
      ...all.filter((x) => x.id !== host?.id).map((x): [string, string] => [x.id, `${x.name} (${x.address})`])],
    host?.jumpHost ?? "",
  );
  const keepalive = h("input", { type: "number", min: "0", max: "3600", value: host?.keepaliveSecs ?? "", placeholder: L("Genel ayar", "Global setting") });
  const startup = textInput(host?.startup, { placeholder: "tmux new -A -s main" });
  const forward = check(
    L("Agent'ı sunucuya ilet (ssh -A)", "Forward the agent to the server (ssh -A)"),
    host?.forwardAgent ?? false,
    L(
      "Sunucudan başka sunuculara ve git'e anahtarınla bağlanabilirsin. Sunucunun root'u da anahtarlarını kullanabilir; yalnızca güvendiğin sunucuda aç.",
      "Lets you reach other servers and git from this server with your keys. The server's root can use your keys too, so only turn it on for servers you trust.",
    ),
  );
  const proxy = textInput(host?.proxy, { placeholder: L("Genel ayar", "Global setting") });
  const look = overrideFields(readOverrides(host?.overrides), prefs, L("Grup veya genel ayar", "Group or global setting"));
  const more = h(
    "details",
    {},
    h("summary", {}, L("Bağlantı ve görünüm", "Connection and appearance")),
    h(
      "div",
      { class: "grid" },
      h("div", { class: "span-4", "data-only": "ssh" }, field("Jump host", jump, L("Önce bu sunucuya bağlanılır. Kimliği ve sunucu anahtarı ayrıca doğrulanır.", "Connects through this host first. Its login and host key are checked separately."))),
      h("div", { class: "span-2", "data-only": "ssh" }, field(L("Keepalive (saniye)", "Keepalive (seconds)"), keepalive, L("0 yazarsan kapanır", "0 turns it off"))),
      h("div", { class: "span-6" }, field(L("Bağlanınca çalıştır", "Run after connecting"), startup, L("Parola yazma.", "Do not put passwords here."))),
      h("div", { class: "span-6", "data-only": "ssh telnet" }, field(L("Vekil sunucu (proxy)", "Proxy"), proxy,
        L("socks5://sunucu:1080 veya http://sunucu:3128. Vekili kapatmak için direct yaz.", "socks5://host:1080 or http://host:3128. Type direct to bypass the proxy."))),
      h("div", { class: "span-6", "data-only": "ssh" }, forward.el),
    ),
    look.el,
  );
  more.open = !!(host?.jumpHost || host?.startup || host?.forwardAgent || host?.proxy || Object.keys(readOverrides(host?.overrides)).length);

  const read = (): Host => {
    if (proto === "ssh") {
      if (auth.kind === "bitwarden" && !auth.itemId) throw L("Bir Bitwarden kaydı seç", "Choose a Bitwarden item");
      if (auth.kind === "keyFile" && !auth.path.trim()) throw L("Anahtar dosyasının yolunu yaz", "Enter the key file path");
      if (auth.kind !== "bitwarden" && !user.value.trim()) throw L("Kullanıcı adı gerekli", "A username is required");
    }
    return {
      id: host?.id ?? "",
      name: name.value,
      address: address.value,
      port: Number(port.value),
      user: user.value.trim(),
      group: group.value.trim(),
      tags: tags.value.split(",").map((t) => t.trim()).filter(Boolean),
      color,
      auth,
      jumpHost: jump.value,
      startup: startup.value.trim(),
      keepaliveSecs: keepalive.value === "" ? null : Number(keepalive.value),
      overrides: look.read(),
      protocol: proto,
      baud: Number(baud.value),
      forwardAgent: proto === "ssh" && forward.input.checked,
      proxy: proxy.value.trim(),
    };
  };
  const telnetWarning = h("small", { class: "warn-text" }, L(
    "Telnet şifresizdir: yazdıkların ve parolalar ağda açık gider. Yalnızca güvenli yönetim ağındaki cihazlar için kullan.",
    "Telnet is not encrypted: what you type, including passwords, crosses the network in plain text. Use it only for devices on a trusted management network.",
  ));
  const applyProto = () => {
    for (const el of body.querySelectorAll<HTMLElement>("[data-only]")) {
      el.hidden = !el.dataset.only!.split(" ").includes(proto);
    }
    telnetWarning.hidden = proto !== "telnet";
    if (proto === "telnet" && port.value === "22") port.value = "23";
    if (proto === "ssh" && port.value === "23") port.value = "22";
    if (proto === "serial") {
      address.placeholder = WINDOWS ? "COM3" : "/dev/ttyUSB0";
      address.setAttribute("list", "serial-ports");
      void api.serialPorts().then((list) => devices.replaceChildren(...list.map((d) => h("option", { value: d }))), () => {});
    } else {
      address.placeholder = L("10.0.0.10 veya bastion.lab", "10.0.0.10 or bastion.lab");
      address.removeAttribute("list");
    }
  };
  const save = h("button", { class: "btn primary", type: "submit" }, L("Kaydet", "Save"));
  const submit = () =>
    busy(save, async () => {
      await api.saveHost(read());
      close();
      done();
    }, (m) => (error.textContent = m));

  const remove = async () => {
    if (!host) return;
    const ok = await ask(
      L("Sunucu silinsin mi?", "Delete this host?"),
      L(`${host.name} ve ona bağlı tüneller silinecek.`, `${host.name} and its tunnels will be deleted.`),
      L("Sil", "Delete"),
      undefined,
      true,
    );
    if (!ok) return;
    try {
      await api.deleteHost(host.id);
      close();
      done();
    } catch (e) {
      error.textContent = errorText(e);
    }
  };
  const forget = async () => {
    if (!host) return;
    try {
      const had = await api.forgetKnownHost(host.address, host.port);
      toast(had ? L("Kayıtlı sunucu anahtarı silindi", "Saved host key removed") : L("Kayıtlı sunucu anahtarı yok", "There is no saved host key"));
    } catch (e) {
      toast(errorText(e), "error");
    }
  };

  body.append(
    h(
      "form",
      { onsubmit: (e: Event) => (e.preventDefault(), void submit()) },
      h("datalist", { id: "groups" }, ...groups.map((g) => h("option", { value: g }))),
      devices,
      h("div", { class: "field" }, h("span", {}, L("Bağlantı türü", "Connection type")),
        segments(L("Bağlantı türü", "Connection type"), [["ssh", "SSH"], ["telnet", "Telnet"], ["serial", L("Seri port", "Serial port")]] as [Protocol, string][], proto, (p) => {
          proto = p;
          applyProto();
        }),
        telnetWarning),
      h(
        "div",
        { class: "grid" },
        h("div", { class: "span-4" }, field(L("Adres", "Address"), address)),
        h("div", { class: "span-2", "data-only": "ssh telnet" }, field("Port", port)),
        h("div", { class: "span-2", "data-only": "serial" }, field(L("Hız (baud)", "Speed (baud)"), baud)),
        h("div", { class: "span-3" }, field(L("Görünen ad", "Display name"), name)),
        h("div", { class: "span-3", "data-only": "ssh" }, field(L("Kullanıcı", "User"), user)),
        h("div", { class: "span-3" }, field(L("Grup", "Group"), group)),
        h("div", { class: "span-3" }, field(L("Etiketler", "Tags"), tags, L("Virgülle ayır", "Separate with commas"))),
      ),
      h("div", { class: "field" }, h("span", {}, L("Renk", "Color")), swatches),
      h(
        "div",
        { class: "field", "data-only": "ssh" },
        h("span", {}, L("Kimlik yöntemi", "Authentication")),
        segments(L("Kimlik yöntemi", "Authentication"), authKinds, auth.kind, (kind) => {
          auth = emptyAuth(kind, host?.auth);
          drawAuth();
        }),
        detail,
      ),
      more,
      error,
      h(
        "div",
        { class: "row between gap-top" },
        existing
          ? h(
              "div",
              { class: "row" },
              h("button", { class: "btn danger", type: "button", onclick: () => void remove() }, L("Sil", "Delete")),
              h("button", {
                class: "btn ghost",
                type: "button",
                title: L("Sunucu yeniden kurulduysa kullan. Sonraki bağlantıda parmak izi yeniden sorulur.", "Use this if the server was reinstalled. The fingerprint is asked again on the next connection."),
                onclick: () => void forget(),
              }, L("Sunucu anahtarını unut", "Forget host key")),
            )
          : h("span"),
        h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: close }, L("Vazgeç", "Cancel")), save),
      ),
    ),
  );
  applyProto();
  address.focus();
}

function emptyAuth(kind: Auth["kind"], original?: Auth): Auth {
  if (original?.kind === kind) return original;
  switch (kind) {
    case "agent": return { kind };
    case "bitwarden": return { kind, itemId: "", itemName: "" };
    case "keyFile": return { kind, path: "" };
    case "password": return { kind };
  }
}

function authDetail(auth: Auth, set: (a: Auth) => void): HTMLElement {
  switch (auth.kind) {
    case "password":
      return h("p", { class: "hint" }, L("Parola her bağlantıda sorulur ve kaydedilmez.", "The password is asked each time and never saved."));
    case "keyFile":
      return field(
        L("Dosya yolu", "File path"),
        textInput(auth.path, {
          placeholder: "/home/me/.ssh/id_ed25519",
          oninput: (e: Event) => set({ kind: "keyFile", path: (e.target as HTMLInputElement).value }),
        }),
        L("Yalnızca dosya yolu saklanır. Şifreli anahtarın parolası bağlanırken sorulur.", "Only the path is saved. An encrypted key's passphrase is asked when connecting."),
      );
    case "agent":
      return agentDetail(auth, set);
    case "bitwarden":
      return bitwardenDetail(auth, set);
  }
}

function agentDetail(auth: Extract<Auth, { kind: "agent" }>, set: (a: Auth) => void) {
  const el = h(
    "select",
    { onchange: () => set({ kind: "agent", fingerprint: el.value || null }) },
    h("option", { value: "" }, L("Agent'taki tüm anahtarları dene", "Try every key in the agent")),
  );
  if (auth.fingerprint) {
    el.append(h("option", { value: auth.fingerprint }, auth.fingerprint));
    el.value = auth.fingerprint;
  }
  const hint = h("small", {}, L(
    "Çok anahtarın varsa birini seçmek sunucunun deneme sınırına takılmanı önler.",
    "If you have many keys, choosing one avoids the server's attempt limit.",
  ));
  // Anahtar listesi yalnızca istenince alınır: kilitli Bitwarden kendi penceresini öne getirir.
  const load = h("button", {
    class: "btn small",
    type: "button",
    onclick: () =>
      void busy(load, async () => {
        const s = await api.agentStatus();
        for (const k of s.keys) {
          const label = `${k.comment || L("Adsız anahtar", "Unnamed key")} (${k.algorithm})`;
          const known = [...el.options].find((o) => o.value === k.fingerprint);
          if (known) known.textContent = label;
          else el.append(h("option", { value: k.fingerprint }, label));
        }
        hint.textContent = s.error ?? L(`${s.keys.length} anahtar bulundu.`, `${s.keys.length} key(s) found.`);
      }, (m) => (hint.textContent = m)),
  }, L("Anahtarları getir", "Load keys"));
  return h("div", { class: "field" }, h("span", {}, L("Anahtar", "Key")), h("div", { class: "row" }, el, load), hint);
}

function bitwardenDetail(auth: Extract<Auth, { kind: "bitwarden" }>, set: (a: Auth) => void) {
  const pickedText = (name: string) =>
    name ? `${L("Seçili", "Selected")}: ${name}` : L("Henüz kayıt seçilmedi", "No item selected yet");
  const picked = h("p", { class: "picked" }, pickedText(auth.itemName));
  const results = h("div", { class: "results" });
  let timer = 0;
  let seq = 0;
  const show = (items: BwItem[]) =>
    results.replaceChildren(
      ...items.map((it) =>
        h(
          "button",
          {
            type: "button",
            class: "result",
            onclick: () => {
              set({ kind: "bitwarden", itemId: it.id, itemName: it.name });
              picked.textContent = pickedText(it.name);
              results.replaceChildren();
            },
          },
          icon(it.kind === "sshKey" ? "key" : "lock"),
          h("strong", {}, it.name),
          h("span", { class: "muted" }, it.kind === "sshKey" ? L("SSH anahtarı", "SSH key") : (it.username ?? "")),
        ),
      ),
    );
  const search = async (q: string) => {
    const mine = ++seq;
    results.replaceChildren(h("p", { class: "hint" }, L("Aranıyor", "Searching")));
    try {
      const items = await api.bwSearch(q);
      if (mine !== seq) return;
      if (items.length) show(items);
      else results.replaceChildren(h("p", { class: "hint" }, L("Eşleşen kayıt yok.", "No matching items.")));
    } catch (e) {
      if (mine === seq) results.replaceChildren(formError(errorText(e)));
    }
  };
  const input = textInput("", {
    placeholder: L("Bitwarden'da ara", "Search Bitwarden"),
    oninput: () => {
      clearTimeout(timer);
      const q = input.value.trim();
      if (q) timer = window.setTimeout(() => void search(q), 400);
    },
    onkeydown: (e: KeyboardEvent) => e.key === "Enter" && e.preventDefault(),
  });
  return h(
    "div",
    {},
    picked,
    field(L("Kayıt", "Item"), input, L(
      "Yalnızca kaydın kimliği ve adı saklanır. Kullanıcı boşsa kayıttaki ad kullanılır.",
      "Only the item's ID and name are saved. If the user is empty, the item's username is used.",
    )),
    results,
  );
}

// ---- ~/.ssh/config içe aktarma ----

export async function sshConfigDialog(hosts: Host[], done: () => void) {
  let parsed;
  try {
    parsed = await api.sshConfig();
  } catch (e) {
    return toast(errorText(e), "error");
  }
  const { body, close } = modal(L("~/.ssh/config içe aktar", "Import ~/.ssh/config"), "wide");
  const known = (e: SshConfigEntry) =>
    hosts.some((x) => x.name === e.alias && x.address === e.address && x.port === e.port && x.user === e.user);
  const rows = parsed.entries.map((entry) => {
    const duplicate = known(entry);
    const detail = `${entry.user || "?"}@${entry.address}:${entry.port}` +
      (entry.proxyJump ? ` · jump: ${entry.proxyJump}` : "") + (duplicate ? ` · ${L("zaten var", "already added")}` : "");
    return { entry, ...check(entry.alias, !duplicate, detail) };
  });
  const error = formError();
  const save = h("button", { class: "btn primary", type: "submit", disabled: !rows.length }, L("Seçilenleri ekle", "Add selected"));
  const submit = () =>
    busy(save, async () => {
      const chosen = rows.filter((r) => r.input.checked).map((r) => r.entry);
      let unresolved = 0;
      const list = chosen.map((e): Host => {
        // Aynı listede seçilen ya da daha önce eklenmiş sunucu jump host olabilir.
        const jump = chosen.find((x) => x.alias === e.proxyJump)?.alias ?? hosts.find((x) => x.name === e.proxyJump)?.id ?? "";
        if (e.proxyJump && !jump) unresolved++;
        return {
          id: e.alias, name: e.alias, address: e.address, port: e.port, user: e.user, group: "", tags: [], color: "",
          auth: e.identityFile ? { kind: "keyFile", path: e.identityFile } : { kind: "agent" },
          jumpHost: jump, startup: "", keepaliveSecs: null, overrides: null,
        };
      });
      if (!list.length) throw L("En az bir sunucu seç", "Select at least one host");
      const n = await api.importHosts(list);
      close();
      done();
      toast(L(`${n} sunucu eklendi`, `${n} host(s) added`));
      if (unresolved) {
        toast(L(`${unresolved} sunucunun jump host'u bulunamadı. Bu sunucuları düzenleyip seç.`,
          `Jump host not found for ${unresolved} host(s). Edit them to choose one.`), "error");
      }
    }, (m) => (error.textContent = m));
  fill(
    body,
    h(
      "form",
      { onsubmit: (e: Event) => (e.preventDefault(), void submit()) },
      h("p", { class: "hint" }, L("IdentityFile varsa anahtar dosyası, yoksa SSH agent kullanılır.", "Uses the key file if IdentityFile is set, otherwise the SSH agent.")),
      parsed.skipped > 0 && h("p", { class: "warn" }, L(
        `${parsed.skipped} Match veya Include satırı desteklenmediği için uygulanmadı. Sonuçları kontrol et.`,
        `${parsed.skipped} Match or Include line(s) are not supported and were not applied. Check the results.`,
      )),
      h("div", { class: "check-list" }, ...rows.map((r) => r.el)),
      !rows.length && h("p", { class: "empty-note" }, L("Dosyada sunucu bulunamadı.", "No hosts were found in the file.")),
      error,
      h("div", { class: "row end gap-top" }, save),
    ),
  );
}

// ---- Bitwarden ----

export function bitwardenDialog(done: () => void) {
  const { body, close } = modal("Bitwarden", "wide", done);
  const agentBox = h("section", { class: "card" });
  const cliBox = h("section", { class: "card" });
  body.append(agentBox, cliBox);

  const loadAgent = async () => {
    fill(agentBox, h("h3", {}, icon("key"), "SSH Agent"), h("p", { class: "hint" }, L("Agent'a bakılıyor", "Checking the agent")));
    let s: AgentStatus;
    try {
      s = await api.agentStatus();
    } catch (e) {
      agentBox.append(formError(errorText(e)));
      return;
    }
    const refresh = h("button", { class: "btn small", type: "button", onclick: () => void loadAgent() }, icon("refresh"), L("Yenile", "Refresh"));
    fill(
      agentBox,
      h("div", { class: "row between" }, h("h3", {}, icon("key"), "SSH Agent"), refresh),
      s.endpoint
        ? h("p", { class: "mono muted" }, s.endpoint.path)
        : h("p", { class: "hint" }, L(
            "Bitwarden masaüstü uygulamasında Ayarlar > SSH Agent'ı etkinleştir seçeneğini aç.",
            "In the Bitwarden desktop app, turn on Settings > Enable SSH agent.",
          )),
      s.endpoint && s.error && formError(s.error),
      !s.error && !s.keys.length && h("p", { class: "hint" }, L(
        "Bağlantı var ama anahtar yok. Bitwarden kilitli olabilir.",
        "Connected, but there are no keys. Bitwarden may be locked.",
      )),
      ...s.keys.map((k) =>
        h(
          "div",
          { class: "key-row" },
          h("strong", {}, k.comment || L("Adsız anahtar", "Unnamed key")),
          h("span", { class: "chip" }, k.algorithm),
          h("span", { class: "mono muted" }, k.fingerprint),
        ),
      ),
      h("p", { class: "hint" }, L("Özel anahtar agent'ta kalır. Halat yalnızca imza ister.", "Private keys stay in the agent. Halat only asks for signatures.")),
    );
  };

  const loadCli = async () => {
    const title = () => h("h3", {}, icon("shield"), "Bitwarden CLI");
    fill(cliBox, title(), h("p", { class: "hint" }, L("Durum alınıyor", "Checking status")));
    const s = await api.bwStatus().catch((e) => {
      cliBox.append(formError(errorText(e)));
      return null;
    });
    if (!s) return;
    const error = formError(s.error ?? "");
    const fail = (m: string) => (error.textContent = m);
    const action = (label: string, run: () => Promise<void>, after = true) => {
      const b = h(
        "button",
        {
          class: "btn",
          type: "button",
          onclick: () => void busy(b, async () => {
            await run();
            if (after) await loadCli();
          }, fail),
        },
        label,
      );
      return b;
    };
    const account = h("p", { class: "muted" }, [s.userEmail, s.serverUrl ?? "bitwarden.com"].filter(Boolean).join(" · "));

    if (!s.installed) {
      fill(cliBox, title(), h("p", { class: "hint" }, L(
        "bw bulunamadı. SSH agent için gerekmez. Parola kayıtlarını kullanmak için bw'yi kur veya Ayarlar'da yolunu yaz.",
        "bw was not found. The SSH agent does not need it. To use password items, install bw or set its path in Settings.",
      )));
      return;
    }
    if (s.status === "unlocked") {
      fill(
        cliBox,
        h("div", { class: "row between" }, title(), h("span", { class: "chip ok" }, L("Açık", "Unlocked"))),
        account,
        error,
        h(
          "div",
          { class: "row" },
          action(L("Eşitle", "Sync"), async () => {
            await api.bwSync();
            toast(L("Bitwarden eşitlendi", "Bitwarden synced"));
          }, false),
          action(L("Kilitle", "Lock"), api.bwLock),
        ),
      );
      return;
    }
    const pw = h("input", { type: "password", autocomplete: "off", required: true });
    if (s.status === "locked") {
      const go = h("button", { class: "btn primary", type: "submit" }, L("Kilidi aç", "Unlock"));
      fill(
        cliBox,
        h("div", { class: "row between" }, title(), h("span", { class: "chip" }, L("Kilitli", "Locked"))),
        account,
        h(
          "form",
          {
            onsubmit: (e: Event) => {
              e.preventDefault();
              void busy(go, async () => {
                await api.bwUnlock(pw.value);
                close();
                toast(L("Bitwarden CLI açıldı", "Bitwarden CLI unlocked"));
              }, (m) => {
                pw.value = "";
                fail(m);
              });
            },
          },
          field(L("Bitwarden ana parolası", "Bitwarden master password"), pw,
            L("Kaydedilmez. Oturum anahtarı yalnızca bellekte tutulur.", "Not saved. The session key is kept only in memory.")),
          error,
          h("div", { class: "row between" }, action(L("Hesaptan çık", "Log out"), api.bwLogout), go),
        ),
      );
      pw.focus();
      return;
    }
    const server = textInput(s.serverUrl ?? "", { placeholder: "https://vault.example.lan" });
    const email = textInput("", { type: "email", required: true });
    const code = textInput("", { inputmode: "numeric", placeholder: L("Varsa", "If enabled") });
    const go = h("button", { class: "btn primary", type: "submit" }, L("Giriş yap", "Log in"));
    fill(
      cliBox,
      title(),
      h(
        "form",
        {
          onsubmit: (e: Event) => {
            e.preventDefault();
            void busy(go, async () => {
              const url = server.value.trim();
              if (url && url !== (s.serverUrl ?? "")) await api.bwSetServer(url);
              await api.bwLogin(email.value, pw.value, code.value || null);
              pw.value = "";
              await loadCli();
            }, fail);
          },
        },
        field(L("Sunucu", "Server"), server, L(
          "Kendi Bitwarden veya Vaultwarden adresin. bitwarden.com için boş bırak.",
          "Your own Bitwarden or Vaultwarden address. Leave empty for bitwarden.com.",
        )),
        h(
          "div",
          { class: "grid" },
          h("div", { class: "span-6" }, field(L("E-posta", "Email"), email)),
          h("div", { class: "span-4" }, field(L("Ana parola", "Master password"), pw)),
          h("div", { class: "span-2" }, field(L("2FA kodu", "2FA code"), code)),
        ),
        error,
        h("p", { class: "hint" }, L(
          "SSO, API anahtarı ya da yeni cihaz doğrulaması gerekiyorsa terminalde bir kez bw login çalıştır.",
          "For SSO, API keys or new device verification, run bw login once in a terminal.",
        )),
        h("div", { class: "row end" }, go),
      ),
    );
  };

  void loadAgent();
  void loadCli();
}
