import { api, type AgentStatus, type Auth, type BwItem, type Host, type Settings, type Target } from "./api";
import { busy, errorText, field, fill, h, icon, modal, toast } from "./dom";
import { matches } from "./input";
import { COLORS, hostColor } from "./theme";

const text = (value = "", props: Record<string, unknown> = {}) =>
  h("input", { type: "text", value, spellcheck: "false", autocomplete: "off", ...props });

// ---- Hızlı arama ----

type Open = (t: Target, where: "tab" | "row" | "col") => void;

export function palette(hosts: Host[], open: Open, splitOnly = false) {
  const { body, close } = modal(splitOnly ? "Yeni panelde aç" : "Hızlı bağlan", "palette");
  let items: Target[] = [];
  let index = 0;
  const list = h("div", { class: "palette-list", role: "listbox" });

  const choose = (t: Target, e: MouseEvent | KeyboardEvent) => {
    close();
    open(t, splitOnly || !e.ctrlKey ? "tab" : e.shiftKey ? "col" : "row");
  };
  const render = () => {
    const q = input.value.trim();
    items = hosts
      .filter((x) => matches(q, [x.name, x.address, x.user, x.group, ...x.tags]))
      .map((host) => ({ kind: "ssh", host }));
    if (matches(q, ["yerel terminal local shell"])) items.push({ kind: "local" });
    index = Math.min(index, Math.max(0, items.length - 1));
    list.replaceChildren(
      ...items.map((t, i) => {
        const row = h(
          "div",
          {
            class: `palette-item ${i === index ? "active" : ""}`,
            role: "option",
            "aria-selected": String(i === index),
            onclick: (e: MouseEvent) => choose(t, e),
          },
          t.kind === "local" ? icon("terminal") : h("span", { class: "dot" }),
          h("strong", {}, t.kind === "local" ? "Yerel terminal" : t.host.name),
          t.kind === "ssh" && h("span", { class: "muted mono" }, `${t.host.user}@${t.host.address}`),
          t.kind === "ssh" && t.host.group && h("span", { class: "chip" }, t.host.group),
        );
        if (t.kind === "ssh") row.style.setProperty("--host", hostColor(t.host.color));
        return row;
      }),
    );
    if (!items.length) list.append(h("p", { class: "empty-note" }, "Eşleşen sunucu yok."));
    list.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  };
  const input = text("", {
    placeholder: "Ad, adres, grup veya etiket",
    "aria-label": "Sunucu ara",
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
        h("span", {}, h("kbd", {}, "Enter"), " sekme"),
        h("span", {}, h("kbd", {}, "Ctrl+Enter"), " sağa böl"),
        h("span", {}, h("kbd", {}, "Ctrl+Shift+Enter"), " aşağı böl"),
      ),
    );
  }
  render();
  input.focus();
}

// ---- Sunucu düzenleme ----

export function hostDialog(host: Host | null, groups: string[], done: () => void) {
  const { body, close } = modal(host ? "Sunucuyu düzenle" : "Yeni sunucu", "wide");
  const error = h("p", { class: "form-error", role: "alert" });
  const name = text(host?.name, { placeholder: "prod-bastion" });
  const address = text(host?.address, { placeholder: "10.0.0.10 veya bastion.lab", required: true });
  const port = h("input", { type: "number", min: "1", max: "65535", value: host?.port ?? 22, required: true });
  const user = text(host?.user, { placeholder: "core" });
  const group = text(host?.group, { list: "groups", placeholder: "Üretim" });
  const tags = text(host?.tags.join(", "), { placeholder: "ocp, db" });

  let color = host?.color ?? "";
  const swatches = h("div", { class: "swatches", role: "radiogroup", "aria-label": "Renk" });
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

  // Kimlik yöntemi
  let auth: Auth = host?.auth ?? { kind: "agent" };
  const detail = h("div", { class: "auth-detail" });
  const kinds: [Auth["kind"], string][] = [
    ["agent", "SSH agent"],
    ["bitwarden", "Bitwarden kaydı"],
    ["keyFile", "Anahtar dosyası"],
    ["password", "Parola sor"],
  ];
  const segments = h("div", { class: "segments", role: "radiogroup", "aria-label": "Kimlik yöntemi" });
  const setAuth = (a: Auth) => {
    auth = a;
    segments.replaceChildren(
      ...kinds.map(([kind, label]) =>
        h(
          "button",
          {
            type: "button",
            role: "radio",
            "aria-checked": String(kind === auth.kind),
            onclick: () => {
              if (kind === auth.kind) return;
              setAuth(emptyAuth(kind, host?.auth));
              refocus(segments);
            },
          },
          label,
        ),
      ),
    );
    detail.replaceChildren(authDetail(() => auth, (next) => (auth = next)));
  };
  setAuth(auth);

  const save = h("button", { class: "btn primary", type: "submit" }, "Kaydet");
  const submit = () =>
    busy(
      save,
      async () => {
        if (auth.kind === "bitwarden" && !auth.itemId) throw "Bir Bitwarden kaydı seç";
        if (auth.kind === "keyFile" && !auth.path.trim()) throw "Anahtar dosyasının yolunu yaz";
        if (auth.kind !== "bitwarden" && !user.value.trim()) throw "Kullanıcı adı gerekli";
        await api.saveHost({
          id: host?.id ?? "",
          name: name.value,
          address: address.value,
          port: Number(port.value),
          user: user.value.trim(),
          group: group.value.trim(),
          tags: tags.value.split(",").map((t) => t.trim()).filter(Boolean),
          color,
          auth,
        });
        close();
        done();
      },
      (m) => (error.textContent = m),
    );

  body.append(
    h(
      "form",
      { onsubmit: (e: Event) => (e.preventDefault(), void submit()) },
      h("datalist", { id: "groups" }, ...groups.map((g) => h("option", { value: g }))),
      h(
        "div",
        { class: "grid" },
        h("div", { class: "span-4" }, field("Adres", address)),
        h("div", { class: "span-2" }, field("Port", port)),
        h("div", { class: "span-3" }, field("Görünen ad", name)),
        h("div", { class: "span-3" }, field("Kullanıcı", user)),
        h("div", { class: "span-3" }, field("Grup", group)),
        h("div", { class: "span-3" }, field("Etiketler", tags, "Virgülle ayır")),
      ),
      h("div", { class: "field" }, h("span", {}, "Renk"), swatches),
      h("div", { class: "field" }, h("span", {}, "Kimlik yöntemi"), segments, detail),
      error,
      h(
        "div",
        { class: "row between" },
        host
          ? h(
              "div",
              { class: "row" },
              confirmButton("Sil", "Silmeyi onayla", async () => {
                await api.deleteHost(host.id);
                close();
                done();
              }),
              h(
                "button",
                {
                  class: "btn ghost",
                  type: "button",
                  title: "Sunucu yeniden kurulduysa kullan. Sonraki bağlantıda parmak izi yeniden sorulur.",
                  onclick: async () => {
                    try {
                      const had = await api.forgetKnownHost(host.address, host.port);
                      toast(had ? "Kayıtlı sunucu anahtarı silindi" : "Kayıtlı sunucu anahtarı yok");
                    } catch (e) {
                      toast(errorText(e), "error");
                    }
                  },
                },
                "Sunucu anahtarını unut",
              ),
            )
          : h("span"),
        h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: close }, "Vazgeç"), save),
      ),
    ),
  );
  address.focus();
}

/** Düğmeler yeniden çizildikten sonra klavye odağını seçili olana verir. */
function refocus(group: HTMLElement) {
  group.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
}

function confirmButton(label: string, confirm: string, run: () => Promise<void>) {
  let armed = false;
  const btn = h(
    "button",
    {
      class: "btn danger",
      type: "button",
      onclick: () => {
        if (armed) return void busy(btn, run);
        armed = true;
        btn.textContent = confirm;
        setTimeout(() => {
          armed = false;
          btn.textContent = label;
        }, 3000);
      },
    },
    label,
  );
  return btn;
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

function authDetail(get: () => Auth, set: (a: Auth) => void): HTMLElement {
  const auth = get();
  switch (auth.kind) {
    case "password":
      return h("p", { class: "hint" }, "Parola her bağlantıda sorulur ve kaydedilmez.");
    case "keyFile":
      return field(
        "Dosya yolu",
        text(auth.path, {
          placeholder: "/home/kullanici/.ssh/id_ed25519",
          oninput: (e: Event) => set({ kind: "keyFile", path: (e.target as HTMLInputElement).value }),
        }),
        "Yalnızca dosya yolu saklanır. Şifreli anahtarın parolası bağlanırken sorulur.",
      );
    case "agent": {
      const select = h(
        "select",
        { onchange: () => set({ kind: "agent", fingerprint: select.value || null }) },
        h("option", { value: "" }, "Agent'taki tüm anahtarları dene"),
      );
      if (auth.fingerprint) {
        select.append(h("option", { value: auth.fingerprint }, auth.fingerprint));
        select.value = auth.fingerprint;
      }
      const hint = h("small", {}, "Agent'a bakılıyor");
      api.agentStatus().then(
        (s) => {
          for (const k of s.keys) {
            const label = `${k.comment || "Adsız anahtar"} (${k.algorithm})`;
            const known = [...select.options].find((o) => o.value === k.fingerprint);
            if (known) known.textContent = label;
            else select.append(h("option", { value: k.fingerprint }, label));
          }
          hint.textContent =
            s.error ?? `${s.keys.length} anahtar bulundu. Çok anahtarın varsa birini seçmek sunucunun deneme sınırına takılmanı önler.`;
        },
        (e) => (hint.textContent = errorText(e)),
      );
      return h("label", { class: "field" }, h("span", {}, "Anahtar"), select, hint);
    }
    case "bitwarden": {
      const picked = h("p", { class: "picked" }, auth.itemName ? `Seçili: ${auth.itemName}` : "Henüz kayıt seçilmedi");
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
                  picked.textContent = `Seçili: ${it.name}`;
                  results.replaceChildren();
                },
              },
              icon(it.kind === "sshKey" ? "key" : "lock"),
              h("strong", {}, it.name),
              h("span", { class: "muted" }, it.kind === "sshKey" ? "SSH anahtarı" : (it.username ?? "")),
            ),
          ),
        );
      const search = async (q: string) => {
        const mine = ++seq;
        results.replaceChildren(h("p", { class: "hint" }, "Aranıyor"));
        try {
          const items = await api.bwSearch(q);
          if (mine !== seq) return;
          if (items.length) show(items);
          else results.replaceChildren(h("p", { class: "hint" }, "Eşleşen kayıt yok."));
        } catch (e) {
          if (mine === seq) results.replaceChildren(h("p", { class: "form-error" }, errorText(e)));
        }
      };
      const input = text("", {
        placeholder: "Bitwarden'da ara",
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
        field("Kayıt", input, "Yalnızca kaydın kimliği ve adı saklanır. Kullanıcı boşsa kayıttaki ad kullanılır."),
        results,
      );
    }
  }
}

// ---- Bitwarden ----

export function bitwardenDialog(done: () => void) {
  const { body, close } = modal("Bitwarden", "wide", done);
  const agentBox = h("section", { class: "card" });
  const cliBox = h("section", { class: "card" });
  body.append(agentBox, cliBox);

  const loadAgent = async () => {
    agentBox.replaceChildren(h("h3", {}, icon("key"), "SSH Agent"), h("p", { class: "hint" }, "Agent'a bakılıyor"));
    let s: AgentStatus;
    try {
      s = await api.agentStatus();
    } catch (e) {
      agentBox.append(h("p", { class: "form-error" }, errorText(e)));
      return;
    }
    const refresh = h("button", { class: "btn small", type: "button", onclick: () => void loadAgent() }, icon("refresh"), "Yenile");
    fill(
      agentBox,
      h("div", { class: "row between" }, h("h3", {}, icon("key"), "SSH Agent"), refresh),
      s.endpoint
        ? h("p", { class: "mono muted" }, s.endpoint.path)
        : h("p", { class: "hint" }, "Bitwarden masaüstü uygulamasında Ayarlar > SSH Agent'ı etkinleştir seçeneğini aç."),
      s.endpoint && s.error && h("p", { class: "form-error" }, s.error),
      !s.error && !s.keys.length && h("p", { class: "hint" }, "Bağlantı var ama anahtar yok. Bitwarden kilitli olabilir."),
      ...s.keys.map((k) =>
        h(
          "div",
          { class: "key-row" },
          h("strong", {}, k.comment || "Adsız anahtar"),
          h("span", { class: "chip" }, k.algorithm),
          h("span", { class: "mono muted" }, k.fingerprint),
        ),
      ),
      h("p", { class: "hint" }, "Özel anahtar Bitwarden'da kalır. Halat yalnızca imza ister."),
    );
  };

  const loadCli = async () => {
    const title = () => h("h3", {}, icon("shield"), "Bitwarden CLI");
    cliBox.replaceChildren(title(), h("p", { class: "hint" }, "Durum alınıyor"));
    const s = await api.bwStatus().catch((e) => {
      cliBox.append(h("p", { class: "form-error" }, errorText(e)));
      return null;
    });
    if (!s) return;
    const error = h("p", { class: "form-error", role: "alert" }, s.error ?? "");
    const fail = (m: string) => (error.textContent = m);
    const action = (label: string, run: () => Promise<void>, after = true) => {
      const b = h(
        "button",
        { class: "btn", type: "button", onclick: () => void busy(b, async () => { await run(); if (after) await loadCli(); }, fail) },
        label,
      );
      return b;
    };
    const account = h("p", { class: "muted" }, [s.userEmail, s.serverUrl ?? "bitwarden.com"].filter(Boolean).join(" · "));

    if (!s.installed) {
      cliBox.replaceChildren(
        title(),
        h("p", { class: "hint" }, "bw bulunamadı. SSH agent için gerekmez. Parola kayıtlarını kullanmak için bw'yi kur veya Ayarlar'da yolunu yaz."),
      );
      return;
    }
    if (s.status === "unlocked") {
      cliBox.replaceChildren(
        h("div", { class: "row between" }, title(), h("span", { class: "chip ok" }, "Açık")),
        account,
        error,
        h(
          "div",
          { class: "row" },
          action("Eşitle", async () => { await api.bwSync(); toast("Bitwarden eşitlendi"); }, false),
          action("Kilitle", api.bwLock),
        ),
      );
      return;
    }
    const pw = h("input", { type: "password", autocomplete: "off", required: true });
    if (s.status === "locked") {
      const go = h("button", { class: "btn primary", type: "submit" }, "Kilidi aç");
      cliBox.replaceChildren(
        h("div", { class: "row between" }, title(), h("span", { class: "chip" }, "Kilitli")),
        account,
        h(
          "form",
          {
            onsubmit: (e: Event) => {
              e.preventDefault();
              void busy(go, async () => {
                await api.bwUnlock(pw.value);
                close();
                toast("Bitwarden CLI açıldı");
              }, (m) => { pw.value = ""; fail(m); });
            },
          },
          field("Bitwarden ana parolası", pw, "Kaydedilmez. Oturum anahtarı yalnızca bellekte tutulur."),
          error,
          h("div", { class: "row between" }, action("Hesaptan çık", api.bwLogout), go),
        ),
      );
      pw.focus();
      return;
    }
    const server = text(s.serverUrl ?? "", { placeholder: "https://vault.sirket.lan" });
    const email = text("", { type: "email", required: true });
    const code = text("", { inputmode: "numeric", placeholder: "Varsa" });
    const go = h("button", { class: "btn primary", type: "submit" }, "Giriş yap");
    cliBox.replaceChildren(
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
        field("Sunucu", server, "Kendi Bitwarden veya Vaultwarden adresin. bitwarden.com için boş bırak."),
        h(
          "div",
          { class: "grid" },
          h("div", { class: "span-6" }, field("E-posta", email)),
          h("div", { class: "span-4" }, field("Ana parola", pw)),
          h("div", { class: "span-2" }, field("2FA kodu", code)),
        ),
        error,
        h("p", { class: "hint" }, "SSO, API anahtarı ya da yeni cihaz doğrulaması gerekiyorsa terminalde bir kez bw login çalıştır."),
        h("div", { class: "row end" }, go),
      ),
    );
  };

  void loadAgent();
  void loadCli();
}

// ---- Ayarlar ----

export function settingsDialog(current: Settings, done: (s: Settings) => void) {
  const { body, close } = modal("Ayarlar");
  const error = h("p", { class: "form-error", role: "alert" });
  const font = h("input", { type: "number", min: "9", max: "28", value: current.fontSize, required: true });
  const lock = h("input", { type: "number", min: "0", max: "1440", value: current.autoLockMinutes, required: true });
  const socket = text(current.agentSocket, { placeholder: "Otomatik bul" });
  const bw = text(current.bwPath, { placeholder: "PATH içindeki bw" });
  const save = h("button", { class: "btn primary", type: "submit" }, "Kaydet");
  body.append(
    h(
      "form",
      {
        onsubmit: (e: Event) => {
          e.preventDefault();
          void busy(save, async () => {
            const next: Settings = {
              fontSize: Number(font.value),
              autoLockMinutes: Number(lock.value),
              agentSocket: socket.value.trim(),
              bwPath: bw.value.trim(),
            };
            await api.saveSettings(next);
            close();
            done(next);
          }, (m) => (error.textContent = m));
        },
      },
      h(
        "div",
        { class: "grid" },
        h("div", { class: "span-3" }, field("Yazı boyutu", font)),
        h("div", { class: "span-3" }, field("Otomatik kilit (dakika)", lock, "0 yazarsan kapanır")),
      ),
      field("SSH agent adresi", socket, "Unix soketi veya Windows named pipe"),
      field("Bitwarden CLI yolu", bw),
      error,
      h("div", { class: "row end" }, h("button", { class: "btn", type: "button", onclick: close }, "Vazgeç"), save),
    ),
  );
  font.focus();
}
