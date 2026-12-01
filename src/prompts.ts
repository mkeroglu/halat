// SSH bağlantısının kullanıcıya sorduğu sorular. Panelde örtü, tünelde pencere olarak gösterilir.
import { api, type SessionEvent } from "./api";
import { h, modal } from "./dom";
import { L } from "./i18n";

export type PromptEvent = Extract<SessionEvent, { promptId: number }>;

export function isPrompt(e: SessionEvent): e is PromptEvent {
  return e.type === "hostKey" || e.type === "prompt";
}

export function promptForm(e: PromptEvent, answer: (a: string[] | null) => void) {
  const cancel = h("button", { class: "btn", type: "button", onclick: () => answer(null) }, L("Vazgeç", "Cancel"));
  if (e.type === "hostKey") {
    const ok = h("button", { class: "btn primary", type: "submit" }, L("Güven ve bağlan", "Trust and connect"));
    const form = h(
      "form",
      { class: "pane-form", onsubmit: (ev: Event) => (ev.preventDefault(), answer(["accept"])) },
      h("h3", {}, L("Bu sunucuya ilk kez bağlanıyorsun", "First connection to this host")),
      h("p", {}, L(
        "Parmak izini sunucu yöneticisinden doğrula. Sonraki bağlantılarda değişirse Halat bağlantıyı engeller.",
        "Check the fingerprint with the server's administrator. Halat blocks the connection if it changes later.",
      )),
      h("dl", {}, h("dt", {}, e.address), h("dd", {}, e.algorithm), h("dd", { class: "mono" }, e.fingerprint)),
      h("div", { class: "row end" }, cancel, ok),
    );
    return { form, focus: ok as HTMLElement };
  }
  const inputs = e.fields.map((f) =>
    h("input", { type: f.echo ? "text" : "password", autocomplete: "off", spellcheck: "false" }),
  );
  const ok = h("button", { class: "btn primary", type: "submit" }, L("Devam", "Continue"));
  const form = h(
    "form",
    { class: "pane-form", onsubmit: (ev: Event) => (ev.preventDefault(), answer(inputs.map((i) => i.value))) },
    h("h3", {}, e.title),
    ...e.fields.map((f, i) => h("label", { class: "field" }, h("span", {}, f.label), inputs[i])),
    h("div", { class: "row end" }, cancel, ok),
  );
  return { form, focus: (inputs[0] ?? ok) as HTMLElement };
}

/** Paneli olmayan bağlantılar (tüneller) için pencere. Kapatılırsa soru iptal edilir. */
export function promptModal(title: string, e: PromptEvent): () => void {
  let done = false;
  const reply = (answers: string[] | null) => {
    if (done) return;
    done = true;
    void api.reply(e.promptId, answers);
    close();
  };
  const { body, close } = modal(title, "", () => reply(null));
  const { form, focus } = promptForm(e, reply);
  body.append(form);
  focus.focus();
  return close;
}
