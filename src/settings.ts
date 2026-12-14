import { openUrl } from "@tauri-apps/plugin-opener";
import { api, type Settings } from "./api";
import { schemeOptions, textInput } from "./dialogs";
import { ask, busy, check, errorText, field, fill, h, iconButton, modal, segments, select, toast } from "./dom";
import { L, lang, saveLang, type Lang } from "./i18n";
import { ACTIONS, allowed, combo, conflict, keysFor, pretty, type Action } from "./keys";
import { FONT_MAX, FONT_MIN, fontStack, normalize, type Appearance, type Prefs } from "./prefs";
import { ANSI_NAMES, findScheme, type Scheme } from "./schemes";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { generateKeyDialog } from "./sshkeys";
import { applyUiTheme, nativeFrame, setNativeFrame, themeKind, uiTheme, type UiTheme } from "./theme";
import { latestRelease, RELEASES } from "./update";

export const VERSION = __APP_VERSION__;
export const FONTS = ["JetBrains Mono", "Cascadia Mono", "Cascadia Code", "Consolas", "Fira Code", "Menlo", "Hack", "DejaVu Sans Mono", "Ubuntu Mono"];

type Section = "general" | "look" | "terminal" | "keys" | "connection" | "security" | "about";

export interface SettingsHooks {
  settings: Settings;
  prefs: Prefs;
  save(settings: Settings, prefs: Prefs): Promise<void>;
  /** Yedek yüklendikten sonra her şeyi kasadan yeniden okur. */
  reload(): Promise<void>;
  hasSessions(): boolean;
}

export function settingsDialog(hooks: SettingsHooks, start: Section = "general") {
  // Kaydedilene kadar kopya üzerinde çalışılır.
  const prefs = structuredClone(hooks.prefs);
  const settings = { ...hooks.settings };
  const originalTheme = uiTheme();
  let nextFrame = nativeFrame();
  let saved = false;
  const { body, close } = modal(L("Ayarlar", "Settings"), "settings", () => {
    if (!saved && uiTheme() !== originalTheme) applyUiTheme(originalTheme);
  });
  let nextLang: Lang = lang;
  const content = h("div", { class: "settings-content" });
  const error = h("p", { class: "form-error", role: "alert" });

  const sections: Record<Section, [string, () => HTMLElement]> = {
    general: [L("Genel", "General"), general],
    look: [L("Görünüm", "Appearance"), look],
    terminal: [L("Terminal", "Terminal"), terminal],
    keys: [L("Kısayollar", "Shortcuts"), keys],
    connection: [L("Bağlantı", "Connection"), connection],
    security: [L("Güvenlik ve yedek", "Security and backup"), security],
    about: [L("Hakkında", "About"), about],
  };
  let current = start;
  const nav = h("nav", { class: "settings-nav" });
  const show = (s: Section) => {
    current = s;
    nav.replaceChildren(
      ...(Object.keys(sections) as Section[]).map((k) =>
        h("button", {
          type: "button",
          "aria-current": k === current ? "page" : undefined,
          onclick: () => {
            show(k);
            nav.querySelector<HTMLElement>("[aria-current]")?.focus();
          },
        }, sections[k][0]),
      ),
    );
    content.replaceChildren(sections[s][1]());
    content.scrollTop = 0;
  };

  const numberInput = (value: number, min: number, max: number, set: (v: number) => void, step = 1) =>
    h("input", {
      type: "number", min, max, step, value, required: true,
      oninput: (e: Event) => {
        const el = e.target as HTMLInputElement;
        if (el.value !== "" && el.validity.valid) set(el.valueAsNumber);
      },
    });
  const toggle = (label: string, value: boolean, set: (v: boolean) => void, hint?: string) => {
    const c = check(label, value, hint);
    c.input.addEventListener("change", () => set(c.input.checked));
    return c.el;
  };
  const textSetting = (key: "agentSocket" | "bwPath" | "ocPath" | "logDir" | "dockerPath" | "proxy", placeholder: string) =>
    textInput(settings[key], {
      placeholder,
      oninput: (e: Event) => (settings[key] = (e.target as HTMLInputElement).value.trim()),
    });

  function general() {
    return h(
      "div",
      {},
      h(
        "div",
        { class: "field" },
        h("span", {}, L("Dil", "Language")),
        segments<Lang>(L("Dil", "Language"), [["tr", "Türkçe"], ["en", "English"]], nextLang, (v) => (nextLang = v)),
      ),
      h(
        "div",
        { class: "field" },
        h("span", {}, L("Arayüz teması", "App theme")),
        segments<UiTheme>(L("Arayüz teması", "App theme"),
          [["dark", L("Koyu", "Dark")], ["light", L("Açık", "Light")], ["pink", L("Pembe", "Pink")], ["system", L("Sistem", "System")]],
          uiTheme(), (v) => applyUiTheme(v)),
      ),
      h(
        "div",
        { class: "field" },
        h("span", {}, L("Düzen", "Layout")),
        segments<Prefs["layout"]>(L("Düzen", "Layout"),
          [["classic", L("Klasik: sunucu listesi solda", "Classic: host list on the left")], ["cards", L("Kartlar: Termius tarzı", "Cards: Termius style")]],
          prefs.layout, (v) => (prefs.layout = v)),
      ),
      h(
        "div",
        { class: "field" },
        h("span", {}, L("Pencere başlığı", "Window title bar")),
        segments<"custom" | "native">(L("Pencere başlığı", "Window title bar"),
          [["custom", L("Halat ile aynı renk", "Matches Halat")], ["native", L("İşletim sisteminin", "Operating system")]],
          nextFrame ? "native" : "custom", (v) => (nextFrame = v === "native")),
      ),
      toggle(L("Kopan bağlantıya kendiliğinden yeniden bağlan", "Reconnect dropped connections automatically"), prefs.autoReconnect, (v) => (prefs.autoReconnect = v),
        L("Hatayla kopan SSH oturumunu 2 sn'den 60 sn'ye artan aralıklarla 6 kez dener. exit ile çıkınca denemez.",
          "Retries an SSH session that dropped with an error 6 times, waiting 2 to 60 seconds. Does not retry after exit.")),
      toggle(L("Açılışta son sekmeleri geri getir", "Reopen the last tabs on unlock"), prefs.restoreSession, (v) => (prefs.restoreSession = v),
        L("Kasa açılınca SSH ve yerel terminal sekmeleri yeniden bağlanır. Pod ve container oturumları geri gelmez.",
          "SSH and local terminal tabs reconnect after unlocking. Pod and container sessions are not reopened.")),
      toggle(L("Sunucu durumunu göster", "Show server status"), prefs.showStats, (v) => (prefs.showStats = v),
        L("Panel başlığında CPU, RAM, disk ve yük. Linux sunucularda çalışır, sunucuya bir şey kurulmaz.",
          "CPU, RAM, disk and load in the pane header. Works on Linux servers and installs nothing.")),
    );
  }

  function look() {
    const a = prefs.appearance;
    const preview = h("div", { class: "term-preview" });
    const schemeBox = h("div", {});
    const draw = () => drawPreview(preview, a, findScheme(a.scheme, prefs.customSchemes, themeKind()));
    const set = <K extends keyof Appearance>(k: K, v: Appearance[K]) => {
      a[k] = v;
      draw();
    };
    const drawScheme = () => {
      const picker = select(schemeOptions(prefs), a.scheme, {
        onchange: () => {
          set("scheme", picker.value);
          drawScheme();
        },
      });
      const custom = prefs.customSchemes.find((s) => s.id === a.scheme);
      const copy = h("button", {
        class: "btn small",
        type: "button",
        onclick: () => {
          const base = findScheme(a.scheme, prefs.customSchemes, themeKind());
          const next: Scheme = { ...structuredClone(base), id: `custom-${crypto.randomUUID()}`, name: `${base.name} (${L("kopya", "copy")})` };
          prefs.customSchemes.push(next);
          a.scheme = next.id;
          drawScheme();
          draw();
        },
      }, L("Kopyalayıp düzenle", "Duplicate and edit"));
      fill(
        schemeBox,
        field(L("Renk şeması", "Color scheme"), picker),
        custom
          ? schemeEditor(custom, draw, drawScheme, () => {
              prefs.customSchemes = prefs.customSchemes.filter((s) => s !== custom);
              a.scheme = "auto";
              drawScheme();
              draw();
            })
          : copy,
      );
    };
    const font = textInput(a.fontFamily, {
      list: "fonts",
      oninput: () => set("fontFamily", font.value.trim() || "JetBrains Mono"),
    });
    drawScheme();
    draw();
    return h(
      "div",
      {},
      preview,
      schemeBox,
      h(
        "div",
        { class: "grid gap-top" },
        h("div", { class: "span-6" }, field(L("Yazı tipi", "Font"), font, L("JetBrains Mono uygulamayla gelir. Diğerleri bilgisayarında kurulu olmalı.", "JetBrains Mono is included. Other fonts must be installed on your computer."))),
        h("div", { class: "span-2" }, field(L("Boyut", "Size"), numberInput(a.fontSize, FONT_MIN, FONT_MAX, (v) => set("fontSize", v)))),
        h("div", { class: "span-2" }, field(L("Satır aralığı", "Line height"), numberInput(a.lineHeight, 1, 2, (v) => set("lineHeight", v), 0.05))),
        h("div", { class: "span-2" }, field(L("İmleç", "Cursor"), (() => {
          const el = select([["bar", L("Çizgi", "Bar")], ["block", L("Blok", "Block")], ["underline", L("Alt çizgi", "Underline")]], a.cursorStyle, {
            onchange: () => set("cursorStyle", el.value as Appearance["cursorStyle"]),
          });
          return el;
        })())),
      ),
      toggle(L("İmleç yanıp sönsün", "Blink the cursor"), a.cursorBlink, (v) => set("cursorBlink", v)),
    );
  }

  function terminal() {
    const rules = h("div", { class: "rules" });
    const drawRules = () =>
      fill(
        rules,
        ...prefs.highlights.map((r) =>
          h(
            "div",
            { class: "row" },
            h("input", { type: "color", value: r.color, "aria-label": L("Renk", "Color"), oninput: (e: Event) => (r.color = (e.target as HTMLInputElement).value) }),
            textInput(r.word, { "aria-label": L("Kelime", "Word"), maxlength: "60", oninput: (e: Event) => (r.word = (e.target as HTMLInputElement).value) }),
            iconButton("trash", L("Kuralı sil", "Delete rule"), () => {
              prefs.highlights = prefs.highlights.filter((x) => x !== r);
              drawRules();
            }),
          ),
        ),
        h("button", {
          class: "btn small",
          type: "button",
          onclick: () => {
            prefs.highlights.push({ word: "", color: "#67a5ee" });
            drawRules();
            rules.querySelector<HTMLInputElement>(".row:last-of-type input[type=text]")?.focus();
          },
        }, L("Kelime ekle", "Add word")),
      );
    drawRules();
    const right = select(
      [["menu", L("Menü aç", "Open menu")], ["paste", L("Yapıştır", "Paste")], ["copyPaste", L("Seçim varsa kopyala, yoksa yapıştır", "Copy selection, or paste")]],
      prefs.rightClick,
      { onchange: () => (prefs.rightClick = right.value as Prefs["rightClick"]) },
    );
    return h(
      "div",
      {},
      h("p", { class: "hint" }, L(
        "Metin seçiliyken Ctrl+C kopyalar. Seçim yoksa sunucuya gider ve komutu durdurur.",
        "Ctrl+C copies when text is selected. Otherwise it goes to the server and interrupts the command.",
      )),
      field(L("Fareyi kullanan programlarda sürükleme", "Dragging in programs that use the mouse"), (() => {
        const el = select(
          [["text", L("Metin seçer (programa göndermek için Shift)", "Selects text (Shift sends to the program)")],
            ["program", L("Programa gider (seçmek için Shift)", "Goes to the program (Shift selects text)")]],
          prefs.mouseSelect,
          { onchange: () => (prefs.mouseSelect = el.value as Prefs["mouseSelect"]) },
        );
        return el;
      })(), L("tmux, vim ve tam ekran Claude Code gibi programlar fareyi kullanır. macOS'ta Shift yerine Option.",
        "Programs such as tmux, vim and full-screen Claude Code use the mouse. On macOS use Option instead of Shift.")),
      toggle(L("Programlar panoya yazabilsin (OSC 52)", "Let programs copy to the clipboard (OSC 52)"), prefs.osc52, (v) => (prefs.osc52 = v),
        L("tmux, vim veya Claude Code'da seçilen metin panoya gelir. Programlar panoyu okuyamaz.",
          "Text selected inside tmux, vim or Claude Code reaches your clipboard. Programs can never read it.")),
      toggle(L("Seçince otomatik kopyala", "Copy on select"), prefs.copyOnSelect, (v) => (prefs.copyOnSelect = v)),
      toggle(L("Ctrl+V ile yapıştır", "Paste with Ctrl+V"), prefs.ctrlVPaste, (v) => (prefs.ctrlVPaste = v),
        L("Açıksa vim'de sütun seçimi için Ctrl+Q kullan.", "If on, use Ctrl+Q for visual block mode in vim.")),
      toggle(L("Çok satırlı yapıştırmada sor", "Ask before pasting multiple lines"), prefs.confirmPaste, (v) => (prefs.confirmPaste = v),
        L("Yayın açıkken her zaman sorulur.", "Always asks while broadcast is on.")),
      field(L("Sağ tık", "Right click"), right),
      field(L("Geçmiş (satır)", "Scrollback (lines)"), numberInput(prefs.appearance.scrollback, 100, 200000, (v) => (prefs.appearance.scrollback = Math.round(v)))),
      toggle(L("Kelimeleri renklendir", "Highlight words"), prefs.highlightOn, (v) => (prefs.highlightOn = v),
        L("Yalnızca tam kelimeler, büyük/küçük harf fark etmez.", "Whole words only, ignoring case.")),
      rules,
    );
  }

  function keys() {
    const list = h("div", { class: "key-list" });
    const note = h("p", { class: "form-error", role: "alert" });
    const draw = (focus?: Action) => {
      fill(
        list,
        ...(Object.keys(ACTIONS) as Action[]).map((a) => {
          const btn = h("button", { type: "button", class: "key-btn", "data-action": a, onclick: () => record(a, btn) },
            h("kbd", {}, pretty(keysFor(a, prefs.shortcuts))));
          return h(
            "div",
            { class: "row between" },
            h("span", {}, ACTIONS[a].label),
            h("div", { class: "row" },
              prefs.shortcuts[a] !== undefined && iconButton("refresh", L("Varsayılana dön", "Reset to default"), () => {
                const other = conflict(a, ACTIONS[a].keys, prefs.shortcuts);
                if (other) {
                  note.textContent = `${pretty(ACTIONS[a].keys)}: ${ACTIONS[other].label}`;
                  return;
                }
                delete prefs.shortcuts[a];
                draw(a);
              }),
              btn),
          );
        }),
      );
      if (focus) list.querySelector<HTMLElement>(`[data-action="${focus}"]`)?.focus();
    };
    const record = (a: Action, btn: HTMLButtonElement) => {
      note.textContent = "";
      btn.textContent = L("Tuşlara bas…", "Press keys…");
      const finish = () => {
        btn.removeEventListener("keydown", onKey);
        btn.removeEventListener("blur", onBlur);
      };
      const onBlur = () => {
        finish();
        draw();
      };
      const onKey = (e: KeyboardEvent) => {
        e.preventDefault();
        e.stopPropagation();
        const pressed = combo(e);
        if (!pressed) return;
        finish();
        const other = conflict(a, pressed, prefs.shortcuts);
        if (!allowed(pressed)) {
          note.textContent = L(
            `${pretty(pressed)} terminalde kullanıldığı için seçilemez. Ctrl+Shift, Ctrl+Alt veya bir F tuşu kullan.`,
            `${pretty(pressed)} is used by the terminal. Use Ctrl+Shift, Ctrl+Alt or a function key.`,
          );
        } else if (other) {
          note.textContent = L(`${pretty(pressed)} zaten kullanılıyor: `, `${pretty(pressed)} is already used by: `) + ACTIONS[other].label;
        } else if (pressed === ACTIONS[a].keys) delete prefs.shortcuts[a];
        else prefs.shortcuts[a] = pressed;
        draw(a);
      };
      btn.addEventListener("keydown", onKey);
      btn.addEventListener("blur", onBlur);
      btn.focus();
    };
    draw();
    return h("div", {}, h("p", { class: "hint" }, L("Değiştirmek için kısayola tıkla ve yeni tuşlara bas.", "Click a shortcut, then press the new keys.")), note, list);
  }

  function connection() {
    return h(
      "div",
      {},
      field(L("Keepalive (saniye)", "Keepalive (seconds)"), numberInput(settings.keepaliveSecs, 0, 3600, (v) => (settings.keepaliveSecs = Math.round(v))),
        L("Boştaki bağlantının kopmasını önler. 0 yazarsan kapanır.", "Keeps idle connections open. 0 turns it off.")),
      field(L("Vekil sunucu (proxy)", "Proxy"), textSetting("proxy", L("Yok, doğrudan bağlan", "None, connect directly")),
        L("socks5://sunucu:1080 veya http://sunucu:3128. Kullanıcı gerekiyorsa socks5://ad:parola@sunucu:1080. Sunucu ayarından değiştirilebilir.",
          "socks5://host:1080 or http://host:3128. With a user: socks5://name:password@host:1080. Hosts can override it.")),
      field(L("SSH agent adresi", "SSH agent address"), textSetting("agentSocket", L("Otomatik bul", "Find automatically")), L("Unix soketi veya Windows named pipe", "Unix socket or Windows named pipe")),
      field(L("Bitwarden CLI yolu", "Bitwarden CLI path"), textSetting("bwPath", L("PATH içindeki bw", "bw from PATH"))),
      field(L("oc yolu", "oc path"), textSetting("ocPath", L("PATH içindeki oc veya kubectl", "oc or kubectl from PATH"))),
      field(L("Docker yolu", "Docker path"), textSetting("dockerPath", L("PATH içindeki docker veya podman", "docker or podman from PATH"))),
      field(L("Oturum kayıtları klasörü", "Session recordings folder"), textSetting("logDir", L("Uygulama veri klasörü", "App data folder"))),
      h("section", { class: "card" },
        h("h3", {}, L("SSH anahtarı", "SSH key")),
        h("p", { class: "hint" }, L("Yeni bir Ed25519 anahtarı oluştur. Sunucuya eklemek için bağlı terminalin menüsünü kullan.",
          "Create a new Ed25519 key. To add it to a server, use a connected terminal's menu.")),
        h("div", { class: "row end" }, h("button", { class: "btn", type: "button", onclick: generateKeyDialog }, L("Anahtar oluştur…", "Create key…")))),
    );
  }

  function security() {
    const password = (required = true) => h("input", { type: "password", autocomplete: "off", required });
    const form = (button: string, fields: HTMLElement[], run: () => Promise<void>) => {
      const err = h("p", { class: "form-error", role: "alert" });
      const btn = h("button", { class: "btn", type: "submit" }, button);
      return h(
        "form",
        { onsubmit: (e: Event) => (e.preventDefault(), err.replaceChildren(), void busy(btn, run, (m) => (err.textContent = m))) },
        ...fields, err, h("div", { class: "row end" }, btn),
      );
    };
    const same = (a: HTMLInputElement, b: HTMLInputElement) => {
      if (a.value !== b.value) throw L("Parolalar aynı değil", "The passwords do not match");
    };
    const [current, next, again, backup, backupAgain, restore] = Array.from({ length: 6 }, () => password());
    const withPrefs = check(L("Tema, kısayol, snippet ve düzenleri yedektekilerle değiştir", "Replace themes, shortcuts, snippets and layouts with those in the backup"), false);
    return h(
      "div",
      {},
      field(L("Otomatik kilit (dakika)", "Auto-lock (minutes)"), numberInput(settings.autoLockMinutes, 0, 1440, (v) => (settings.autoLockMinutes = Math.round(v))),
        L("0 yazarsan kapanır. Kilitlenince açık oturumlar ve tüneller sürer.", "0 turns it off. Open sessions and tunnels keep running when locked.")),
      h("section", { class: "card" },
        h("h3", {}, L("Ana parolayı değiştir", "Change master password")),
        form(L("Parolayı değiştir", "Change password"), [
          field(L("Şimdiki parola", "Current password"), current),
          field(L("Yeni parola", "New password"), next, L("En az 10 karakter", "At least 10 characters")),
          field(L("Yeni parola (tekrar)", "New password (again)"), again),
        ], async () => {
          same(next, again);
          await api.changePassword(current.value, next.value);
          current.value = next.value = again.value = "";
          toast(L("Ana parola değişti", "Master password changed"));
        })),
      h("section", { class: "card" },
        h("h3", {}, L("Şifreli yedek al", "Create encrypted backup")),
        h("p", { class: "hint" }, L(
          "Sunucular, tüneller, güvenilen anahtarlar, ayarlar ve snippet'ler. Bağlantı parolaları ve özel anahtarlar kaydedilmez; snippet ve başlangıç komutlarına yazdıkların yedeğe girer.",
          "Hosts, tunnels, trusted keys, settings and snippets. Connection passwords and private keys are never saved, but anything you typed in snippets or startup commands is included.",
        )),
        form(L("Yedek al", "Create backup"), [
          field(L("Yedek parolası", "Backup password"), backup, L("En az 10 karakter. Unutursan yedek açılamaz.", "At least 10 characters. Without it the backup cannot be opened.")),
          field(L("Yedek parolası (tekrar)", "Backup password (again)"), backupAgain),
        ], async () => {
          same(backup, backupAgain);
          if (await api.exportBackup(backup.value)) {
            backup.value = backupAgain.value = "";
            toast(L("Yedek kaydedildi", "Backup saved"));
          }
        })),
      h("section", { class: "card" },
        h("h3", {}, L("Yedekten yükle", "Restore from backup")),
        h("p", { class: "hint" }, L(
          "Eksik kayıtlar eklenir. Var olan sunucular ve güvenilen anahtarlar değişmez. Yalnızca güvendiğin bir yedeği yükle.",
          "Adds missing items. Existing hosts and trusted keys do not change. Only restore a backup you trust.",
        )),
        form(L("Yedek seç ve yükle", "Choose and restore"), [field(L("Yedek parolası", "Backup password"), restore), withPrefs.el], async () => {
          const r = await api.importBackup(restore.value, withPrefs.input.checked);
          if (!r) return;
          saved = true; // tema geri alınmasın
          close();
          await hooks.reload();
          toast(L(`${r.hosts} sunucu ve ${r.tunnels} tünel eklendi`, `Added ${r.hosts} host(s) and ${r.tunnels} tunnel(s)`));
        })),
    );
  }

  function about() {
    const open = (url: string) => () => void openUrl(url).catch((e) => toast(errorText(e), "error"));
    const updateStatus = h("p", { class: "hint", role: "status" });
    const checkBtn = h("button", { class: "btn", type: "button" }, L("Şimdi denetle", "Check now"));
    checkBtn.onclick = () =>
      void busy(checkBtn, async () => {
        const latest = await latestRelease(VERSION);
        updateStatus.textContent = latest
          ? L(`Yeni sürüm var: ${latest}. Sürümleri açıp indirebilirsin.`, `Version ${latest} is available. Open releases to download it.`)
          : L(`En güncel sürümü kullanıyorsun (${VERSION}).`, `You have the latest version (${VERSION}).`);
      }, (m) => (updateStatus.textContent = m));
    const diagBtn = h("button", { class: "btn", type: "button" }, L("Tanı bilgisini kopyala", "Copy diagnostics"));
    diagBtn.onclick = () =>
      void busy(diagBtn, async () => {
        await writeText(await api.diagnostics());
        toast(L("Tanı bilgisi panoya kopyalandı", "Diagnostics copied to the clipboard"));
      });
    return h(
      "div",
      {},
      h("h3", {}, `Halat ${VERSION}`),
      h("p", { class: "hint" }, L(
        "MIT lisanslı açık kaynak. Halat telemetri göndermez. Aşağıda açmadıkça güncelleme de denetlemez.",
        "Open source under the MIT license. Halat sends no telemetry and does not check for updates unless you turn it on below.",
      )),
      h("p", { class: "warn" }, L("Bağımsız bir güvenlik denetiminden geçmedi.", "It has not had an independent security audit.")),
      h("section", { class: "card" },
        h("h3", {}, L("Güncellemeler", "Updates")),
        toggle(L("Haftada bir yeni sürüm var mı diye sor", "Check for a new version once a week"), prefs.updateCheck, (v) => (prefs.updateCheck = v),
          L("Yalnızca GitHub'a sürüm numarası sorulur. Kurulum dosyasını sen indirirsin; Halat kendini güncellemez.",
            "Only the version number is asked from GitHub. You download the installer yourself; Halat never updates itself.")),
        updateStatus,
        h("div", { class: "row end" },
          checkBtn,
          h("button", { class: "btn", type: "button", onclick: open(RELEASES) }, L("Sürümleri tarayıcıda aç", "Open releases in browser")))),
      h("section", { class: "card" },
        h("h3", {}, L("Sorun bildirmek için", "To report a problem")),
        h("p", { class: "hint" }, L(
          "Tanı bilgisi; sürüm, işletim sistemi, ayarların özeti ve son hataları içerir. Parola, anahtar, adres ve kullanıcı adı içermez ama göndermeden önce oku.",
          "Diagnostics include the version, OS, a settings summary and recent errors. They contain no passwords, keys, addresses or usernames, but read them before sending.",
        )),
        h("div", { class: "row end" },
          h("button", { class: "btn", type: "button", onclick: () => void api.diagOpenFolder().catch((e) => toast(errorText(e), "error")) }, L("Günlük klasörünü aç", "Open log folder")),
          diagBtn)),
    );
  }

  const save = h("button", { class: "btn primary", type: "button", onclick: () => void submit() }, L("Kaydet", "Save"));
  const submit = () =>
    busy(save, async () => {
      const invalid = content.querySelector<HTMLInputElement>("input[type=number]:invalid");
      if (invalid) {
        invalid.reportValidity();
        return;
      }
      setNativeFrame(nextFrame);
      await hooks.save(settings, normalize(prefs));
      saved = true;
      close();
      if (nextLang === lang) return;
      saveLang(nextLang);
      // Sayfayı yenilemek açık panelleri siler.
      if (hooks.hasSessions()) {
        toast(L("Dil, Halat yeniden açılınca değişecek", "The language will change the next time you open Halat"));
      } else if (await ask(
        L("Dil değişsin mi?", "Change language now?"),
        L("Kasa kilitlenecek ve arayüz yeni dilde açılacak.", "The vault will lock and the app will reload in the new language."),
        L("Şimdi değiştir", "Change now"),
      )) {
        location.reload();
      }
    }, (m) => (error.textContent = m));

  body.append(
    h("datalist", { id: "fonts" }, ...FONTS.map((f) => h("option", { value: f }))),
    nav,
    content,
    h("footer", { class: "settings-foot" }, error, h("button", { class: "btn", type: "button", onclick: close }, L("Vazgeç", "Cancel")), save),
  );
  show(start);
}

function drawPreview(el: HTMLElement, a: Appearance, s: Scheme) {
  el.style.cssText =
    `background:${s.background};color:${s.foreground};font-size:${a.fontSize}px;line-height:${a.lineHeight}`;
  el.style.fontFamily = fontStack(a.fontFamily);
  const c = (i: number, text: string) => h("span", { style: `color:${s.ansi[i]}` }, text);
  const cursor = h("span", { class: `preview-cursor ${a.cursorStyle} ${a.cursorBlink ? "blink" : ""}` });
  cursor.style.setProperty("--cursor", s.cursor);
  fill(
    el,
    h("div", {}, c(10, "core@bastion"), ":", c(12, "~"), "$ oc get nodes"),
    h("div", {}, "master-0   ", c(2, "Ready"), "      control-plane"),
    h("div", {}, "worker-1   ", c(1, "NotReady"), "   ", c(3, "worker")),
    h("div", {}, h("span", { style: `background:${s.selection}` }, L("seçili metin", "selected text")), " ", c(5, "0O 1lI"), " ", c(6, "=> !="), " ", c(8, "# ğüşıöç")),
    h("div", {}, c(10, "core@bastion"), ":", c(12, "~"), "$ ", cursor),
  );
}

function schemeEditor(s: Scheme, changed: () => void, renamed: () => void, remove: () => void) {
  const color = (label: string, value: string, set: (v: string) => void) =>
    h("label", { class: "color" },
      h("input", {
        type: "color", value, "aria-label": label,
        oninput: (e: Event) => {
          set((e.target as HTMLInputElement).value);
          changed();
        },
      }),
      h("small", {}, label));
  const name = textInput(s.name, { maxlength: "60", onchange: () => {
    s.name = name.value.trim() || s.name;
    renamed();
  } });
  return h(
    "div",
    { class: "scheme-editor" },
    field(L("Şema adı", "Scheme name"), name),
    h(
      "div",
      { class: "colors" },
      color(L("arka plan", "background"), s.background, (v) => (s.background = v)),
      color(L("yazı", "text"), s.foreground, (v) => (s.foreground = v)),
      color(L("imleç", "cursor"), s.cursor, (v) => (s.cursor = v)),
      color(L("seçim", "selection"), s.selection, (v) => (s.selection = v)),
      ...ANSI_NAMES.map((n, i) => color(n, s.ansi[i], (v) => (s.ansi[i] = v))),
    ),
    h("button", { class: "btn small danger", type: "button", onclick: remove }, L("Şemayı sil", "Delete scheme")),
  );
}
