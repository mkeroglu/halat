// SSH anahtarı oluşturma ve sunucuya ekleme (ssh-copy-id gibi).
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { api, type Host } from "./api";
import { textInput } from "./dialogs";
import { busy, errorText, field, h, modal, select, toast } from "./dom";
import { L } from "./i18n";

const password = (placeholder = "") => h("input", { type: "password", autocomplete: "new-password", placeholder });

/** Yeni Ed25519 anahtarı: kullanıcı dosya yerini seçer. Döner: oluşturulan anahtar ya da null. */
function generator(onDone: (g: { path: string; public: string }) => void) {
  const comment = textInput("", { placeholder: L("ör. mehmet@dizustu", "e.g. me@laptop") });
  const pass = password(L("Boş bırakılabilir", "Can be left empty"));
  const again = password();
  const error = h("p", { class: "form-error", role: "alert" });
  const btn = h("button", { class: "btn", type: "button" }, L("Oluştur ve kaydet…", "Create and save…"));
  btn.onclick = () =>
    void busy(btn, async () => {
      error.textContent = "";
      if (pass.value !== again.value) throw L("Parolalar aynı değil", "The passphrases do not match");
      const path = await api.pickSave("id_ed25519");
      if (!path) return;
      const g = await api.keyGenerate(path, comment.value.trim(), pass.value);
      pass.value = again.value = "";
      toast(L(`Anahtar kaydedildi: ${g.path}`, `Key saved: ${g.path}`));
      onDone(g);
    }, (m) => (error.textContent = m));
  return h(
    "div",
    { class: "card" },
    h("p", { class: "hint" }, L(
      "Ed25519 anahtarı. Özel anahtar yalnızca seçtiğin dosyaya yazılır (izin 600), açık anahtar yanına .pub olarak kaydedilir. Parola verirsen dosya şifrelenir; Halat bağlanırken sorar.",
      "An Ed25519 key. The private key is written only to the file you choose (mode 600); the public key is saved next to it as .pub. With a passphrase the file is encrypted and Halat asks for it when connecting.",
    )),
    h("div", { class: "grid" },
      h("div", { class: "span-6" }, field(L("Açıklama", "Comment"), comment)),
      h("div", { class: "span-3" }, field(L("Parola", "Passphrase"), pass)),
      h("div", { class: "span-3" }, field(L("Parola (tekrar)", "Passphrase (again)"), again))),
    error,
    h("div", { class: "row end" }, btn),
  );
}

/** Ayarlardan: yalnızca anahtar oluştur ve açık anahtarı göster. */
export function generateKeyDialog() {
  const { body, close } = modal(L("SSH anahtarı oluştur", "Create SSH key"), "wide");
  const result = h("div");
  body.append(
    generator((g) => {
      const text = h("textarea", { class: "mono", rows: 3, readonly: true }, g.public);
      result.replaceChildren(
        field(L("Açık anahtar", "Public key"), text, L(
          "Bunu sunuculara ekleyebilirsin. Bağlı bir terminalin menüsündeki \"SSH anahtarımı bu sunucuya ekle\" bunu senin için yapar.",
          "Add this to your servers. \"Add my SSH key to this server\" in a connected terminal's menu does it for you.",
        )),
        h("div", { class: "row end" },
          h("button", { class: "btn", type: "button", onclick: () => void writeText(g.public).then(() => toast(L("Kopyalandı", "Copied"))) }, L("Kopyala", "Copy"))),
      );
    }),
    result,
    h("div", { class: "row end gap-top" }, h("button", { class: "btn", type: "button", onclick: close }, L("Kapat", "Close"))),
  );
}

/** Açık anahtarı bağlı terminalin sunucusundaki ~/.ssh/authorized_keys dosyasına ekler. */
export function installKeyDialog(session: number, host: Host, useKeyFile: (path: string) => Promise<void>) {
  const { body, close } = modal(L(`SSH anahtarını ekle: ${host.name}`, `Add SSH key: ${host.name}`), "wide");
  const key = h("textarea", { class: "mono", rows: 3, spellcheck: "false", placeholder: "ssh-ed25519 AAAA… user@pc" });
  const error = h("p", { class: "form-error", role: "alert" });
  let generatedPath: string | null = null;
  const sourceBox = h("div");

  const fromAgent = h("button", { class: "btn", type: "button" }, L("SSH agent'tan…", "From SSH agent…"));
  fromAgent.onclick = () =>
    void busy(fromAgent, async () => {
      const s = await api.agentStatus();
      if (s.error) throw s.error;
      if (!s.keys.length) throw L("Agent'ta anahtar yok", "The agent has no keys");
      const pick = select(s.keys.map((k): [string, string] => [k.public, `${k.comment || L("Adsız", "Unnamed")} (${k.algorithm}) ${k.fingerprint}`]), s.keys[0].public, {
        onchange: () => (key.value = pick.value),
      });
      key.value = pick.value;
      generatedPath = null;
      sourceBox.replaceChildren(field(L("Agent'taki anahtar", "Key in the agent"), pick));
    }, (m) => (error.textContent = m));

  const fromFile = h("button", { class: "btn", type: "button" }, L("Dosyadan…", "From file…"));
  fromFile.onclick = () =>
    void busy(fromFile, async () => {
      const [path] = await api.pickFiles();
      if (!path) return;
      key.value = await api.keyReadPublic(path);
      generatedPath = null;
      sourceBox.replaceChildren();
    }, (m) => (error.textContent = m));

  const fromNew = h("button", { class: "btn", type: "button", onclick: () => {
    sourceBox.replaceChildren(generator((g) => {
      key.value = g.public;
      generatedPath = g.path;
      sourceBox.replaceChildren();
    }));
  } }, L("Yeni anahtar oluştur…", "Create a new key…"));

  const install = h("button", { class: "btn primary", type: "button" }, L("Sunucuya ekle", "Add to server"));
  install.onclick = () =>
    void busy(install, async () => {
      error.textContent = "";
      if (!key.value.trim()) throw L("Önce bir anahtar seç", "Choose a key first");
      const added = await api.keyInstall(session, key.value);
      toast(added
        ? L("Anahtar eklendi. Artık bu anahtarla parolasız girebilirsin.", "Key added. You can now log in with this key without a password.")
        : L("Bu anahtar sunucuda zaten vardı.", "This key was already on the server."));
      const path = generatedPath;
      close();
      if (path) {
        try {
          await useKeyFile(path);
        } catch (e) {
          toast(errorText(e), "error");
        }
      }
    }, (m) => (error.textContent = m));

  body.append(
    h("p", { class: "hint" }, L(
      `Açık anahtar ${host.user || "kullanıcı"} hesabının ~/.ssh/authorized_keys dosyasına eklenir (ssh-copy-id gibi). Özel anahtar sunucuya gönderilmez.`,
      `The public key is appended to ~/.ssh/authorized_keys of ${host.user || "the user"} (like ssh-copy-id). The private key never leaves this computer.`,
    )),
    h("div", { class: "row" }, fromAgent, fromFile, fromNew),
    sourceBox,
    field(L("Açık anahtar", "Public key"), key),
    error,
    h("div", { class: "row end gap-top" }, h("button", { class: "btn", type: "button", onclick: close }, L("Vazgeç", "Cancel")), install),
  );
}
