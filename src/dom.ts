import { L } from "./i18n";

type Child = globalThis.Node | string | null | undefined | false;
type Props = Record<string, unknown>;

/** Küçük DOM yardımcısı. Metinler her zaman text node olur; HTML enjekte edilemez. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") {
      el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (k === "class") el.className = String(v);
    else if (k === "style") el.style.cssText = String(v);
    else if (k === "value" && "value" in el) (el as HTMLInputElement).value = String(v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  el.append(...children.filter((c): c is globalThis.Node | string => !!c));
  // Chromium boş zorunlu alanın üstünde fare durunca "Please fill out this field" gösterir.
  // Hata zaten formun altında yazılıyor; boş title bu ipucunu kapatır.
  if ("required" in el && el.required && !el.hasAttribute("title")) el.setAttribute("title", "");
  return el;
}

/** İçeriği değiştirir; null/false çocukları atlar (replaceChildren "null" yazardı). */
export function fill(el: HTMLElement, ...children: Child[]) {
  el.replaceChildren(...children.filter((c): c is globalThis.Node | string => !!c));
}

// 16x16 çizgi ikonlar (sabit içerik)
const ICONS = {
  search: "M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10ZM11 11l3.5 3.5",
  plus: "M8 3v10M3 8h10",
  terminal: "M2 3h12v10H2zM4.5 6l2 2-2 2M8 10h3",
  splitRight: "M2 3h12v10H2zM8 3v10",
  splitDown: "M2 3h12v10H2zM2 8h12",
  broadcast: "M8 8h.01M5.5 10.5a3.5 3.5 0 0 1 0-5M10.5 5.5a3.5 3.5 0 0 1 0 5M3.5 12.5a6.4 6.4 0 0 1 0-9M12.5 3.5a6.4 6.4 0 0 1 0 9",
  close: "M4 4l8 8M12 4l-8 8",
  zoom: "M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5l-4.5 4.5M2.5 13.5l4.5-4.5",
  lock: "M3.5 7.5h9v6h-9zM5.5 7.5V5a2.5 2.5 0 0 1 5 0v2.5",
  settings: "M2 4.5h7M12 4.5h2M2 11.5h2M7 11.5h7M10.5 6a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM5.5 13a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z",
  edit: "M3 13l.5-3L10.5 3l2.5 2.5L6 12.5z",
  key: "M5.5 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM7.6 7.9 13.5 2M11 4.5l2 2",
  shield: "M8 1.8l5 1.9v4c0 3-2 5.4-5 6.5-3-1.1-5-3.5-5-6.5v-4z",
  chevron: "M6 4l4 4-4 4",
  refresh: "M13 8a5 5 0 1 1-1.5-3.6M13 2v3h-3",
  sidebar: "M2 3h12v10H2zM6 3v10",
  tools: "M2 3h12v10H2zM10 3v10",
  folder: "M2 12.5v-9h4l1.5 2H14v7z",
  file: "M4 2h5l3 3v9H4zM9 2v3h3",
  up: "M8 13V3M4 7l4-4 4 4",
  home: "M2.5 8 8 3l5.5 5M4 7v6.5h8V7",
  download: "M8 2v8M4.5 7 8 10.5 11.5 7M3 13.5h10",
  upload: "M8 10.5v-8M4.5 6 8 2.5 11.5 6M3 13.5h10",
  play: "M5 3l8 5-8 5z",
  stop: "M4 4h8v8H4z",
  record: "M8 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z",
  snippet: "M5.5 4 2 8l3.5 4M10.5 4 14 8l-3.5 4",
  tunnel: "M2 13V8a6 6 0 0 1 12 0v5M5.5 13V8a2.5 2.5 0 0 1 5 0v5",
  cluster: "M8 1.8 13.5 5v6L8 14.2 2.5 11V5zM2.5 5 8 8l5.5-3M8 8v6",
  layout: "M2 3h12v10H2zM7 3v10M7 8h7",
  trash: "M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5 5 13.5h6l.5-9",
  target: "M8 13A5 5 0 1 0 8 3a5 5 0 0 0 0 10ZM8 1v4M8 11v4M1 8h4M11 8h4",
  mute: "M3 3l10 10M5.5 10.5a3.5 3.5 0 0 1-.6-4M8 4.5a3.5 3.5 0 0 1 3.1 5",
  more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
  container: "M2 6.5h12v6.5H2zM4.5 6.5V3h7v3.5M5 9.5h.01M8 9.5h.01M11 9.5h.01",
  grid: "M2.5 2.5h4.5v4.5H2.5zM9 2.5h4.5v4.5H9zM2.5 9h4.5v4.5H2.5zM9 9h4.5v4.5H9z",
  files: "M2 12.5v-9h4l1.5 2H14v7z",
} as const;
export type IconName = keyof typeof ICONS;

export function icon(name: IconName): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", ICONS[name]);
  svg.append(p);
  return svg;
}

export function iconButton(name: IconName, title: string, onClick: (e: MouseEvent) => void, cls = "") {
  return h("button", { class: `icon-btn ${cls}`, title, "aria-label": title, type: "button", onclick: onClick }, icon(name));
}

/** Uygulama logosu: iki iskele babası ve arasında sarkan halat. */
export function logo(size: number): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 64 64");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  const path = (d: string, stroke: string, w: number, dash = "") => {
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", d);
    p.setAttribute("fill", "none");
    p.setAttribute("stroke", stroke);
    p.setAttribute("stroke-width", String(w));
    p.setAttribute("stroke-linecap", dash ? "butt" : "round");
    if (dash) p.setAttribute("stroke-dasharray", dash);
    svg.append(p);
  };
  const rope = "M9 28H22C28 43 36 43 42 28H55";
  path("M16 12V52M48 12V52", "var(--text)", 9);
  path("M11 11H21M43 11H53", "var(--text)", 6);
  path(rope, "var(--bg-1)", 9);
  path(rope, "var(--rope)", 5.5);
  path(rope, "var(--rope-dark)", 5.5, "0.6 3");
  return svg;
}

export function errorText(e: unknown): string {
  return typeof e === "string" ? e : e instanceof Error ? e.message : String(e);
}

let toastBox: HTMLElement | null = null;
export function toast(message: string, kind: "info" | "error" = "info") {
  toastBox ??= document.body.appendChild(h("div", { class: "toasts", "aria-live": "polite" }));
  const t = h("div", { class: `toast ${kind}` }, message);
  toastBox.append(t);
  setTimeout(() => t.remove(), kind === "error" ? 7000 : 3000);
}

/** Yükleme durumunu ve hatayı yöneten düğme sarmalayıcısı. */
export async function busy(btn: HTMLButtonElement, fn: () => Promise<void>, onError?: (m: string) => void) {
  if (btn.disabled) return;
  btn.disabled = true;
  btn.classList.add("busy");
  try {
    await fn();
  } catch (e) {
    if (onError) onError(errorText(e));
    else toast(errorText(e), "error");
  } finally {
    btn.disabled = false;
    btn.classList.remove("busy");
  }
}

export interface Modal { body: HTMLElement; close: () => void }

const openModals = new Set<() => void>();

/** Kilitlemede kullanılır. onClose da çalışır, bekleyen sorular iptal edilir. */
export function closeModals() {
  closeMenu();
  for (const close of [...openModals]) close();
}

export function modal(title: string, cls = "", onClose?: () => void): Modal {
  closeMenu();
  const previous = document.activeElement as HTMLElement | null;
  const body = h("div", { class: "modal-body" });
  const close = () => {
    if (!openModals.delete(close)) return;
    back.remove();
    window.removeEventListener("keydown", onKey, true);
    onClose?.();
    if (!openModals.size) previous?.focus();
  };
  // Dinleyici window'da: içerik yenilenip odak kaybolsa da Esc ve Tab çalışır.
  const onKey = (e: KeyboardEvent) => {
    // Üst üste pencerelerde yalnızca en üstteki yanıt verir.
    if ([...openModals].pop() !== close || menu) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "Tab") trapFocus(e, box);
  };
  const box = h(
    "div",
    { class: `modal ${cls}`, role: "dialog", "aria-modal": "true", "aria-label": title, tabindex: "-1" },
    h("header", {}, h("h2", {}, title), iconButton("close", L("Kapat", "Close"), close)),
    body,
  );
  const back = h("div", { class: "backdrop", onmousedown: (e: MouseEvent) => e.target === back && close() }, box);
  openModals.add(close);
  window.addEventListener("keydown", onKey, true);
  document.body.append(back);
  // Odak arkadaki düğmede kalırsa Enter veya boşluk aynı pencereyi üst üste açar.
  box.focus();
  return { body, close };
}

/** Evet/hayır sorusu. Pencere kapatılırsa false döner. */
export function ask(title: string, text: string, ok: string, detail?: string, danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    let result = false;
    const { body, close } = modal(title, "", () => resolve(result));
    const yes = h("button", {
      class: `btn ${danger ? "danger" : "primary"}`,
      type: "button",
      onclick: () => {
        result = true;
        close();
      },
    }, ok);
    const no = h("button", { class: "btn", type: "button", onclick: close }, L("Vazgeç", "Cancel"));
    fill(
      body,
      h("p", {}, text),
      detail !== undefined && h("pre", { class: "preview" }, detail),
      h("div", { class: "row end gap-top" }, no, yes),
    );
    // Tehlikeli işlemde Enter yanlışlıkla onaylamasın.
    (danger ? no : yes).focus();
  });
}

/** Tek satır metin sorar. Vazgeçilirse null döner. */
export function askText(title: string, label: string, value = "", ok = L("Kaydet", "Save")): Promise<string | null> {
  return new Promise((resolve) => {
    let result: string | null = null;
    const { body, close } = modal(title, "", () => resolve(result));
    const input = h("input", { type: "text", value, required: true, spellcheck: "false", autocomplete: "off" });
    body.append(
      h(
        "form",
        {
          onsubmit: (e: Event) => {
            e.preventDefault();
            if (!input.value.trim()) return;
            result = input.value.trim();
            close();
          },
        },
        field(label, input),
        h("div", { class: "row end" }, h("button", { class: "btn primary", type: "submit" }, ok)),
      ),
    );
    input.select();
  });
}

// ---- Açılır menü ----

export type MenuItem =
  | { label: string; icon?: IconName; hint?: string; disabled?: boolean; danger?: boolean; run: () => void }
  | "separator";

let menu: HTMLElement | null = null;
let menuCleanup: (() => void) | null = null;

export function closeMenu() {
  menuCleanup?.();
}

export function popupMenu(x: number, y: number, items: MenuItem[]) {
  closeMenu();
  const previous = document.activeElement as HTMLElement | null;
  const el = h(
    "div",
    { class: "menu", role: "menu" },
    ...items.map((it) =>
      it === "separator"
        ? h("hr")
        : h(
            "button",
            {
              type: "button",
              role: "menuitem",
              class: it.danger ? "danger" : undefined,
              disabled: it.disabled,
              onclick: () => {
                closeMenu();
                it.run();
              },
            },
            it.icon ? icon(it.icon) : h("span", { class: "icon" }),
            h("span", {}, it.label),
            it.hint && h("kbd", {}, it.hint),
          ),
    ),
  );
  const outside = (e: Event) => !el.contains(e.target as globalThis.Node) && closeMenu();
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    const buttons = [...el.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape" || e.key === "Tab") closeMenu();
    else if (e.key === "ArrowDown") buttons[(i + 1) % buttons.length]?.focus();
    else if (e.key === "ArrowUp") buttons[(i - 1 + buttons.length) % buttons.length]?.focus();
    else return;
    e.preventDefault();
  };
  menuCleanup = () => {
    menu = menuCleanup = null;
    el.remove();
    window.removeEventListener("mousedown", outside, true);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", closeMenu);
    previous?.focus();
  };
  menu = el;
  document.body.append(el);
  const box = el.getBoundingClientRect();
  el.style.left = `${Math.max(4, Math.min(x, innerWidth - box.width - 4))}px`;
  el.style.top = `${Math.max(4, Math.min(y, innerHeight - box.height - 4))}px`;
  el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  window.addEventListener("mousedown", outside, true);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", closeMenu);
}

/** Menüyü bir düğmenin altında açar. */
export function menuUnder(e: Event, items: MenuItem[]) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  popupMenu(r.left, r.bottom + 4, items);
}

function trapFocus(e: KeyboardEvent, box: HTMLElement) {
  const items = [...box.querySelectorAll<HTMLElement>("button, input, select, textarea, summary")].filter(
    (el) => !el.hasAttribute("disabled") && el.offsetParent,
  );
  const first = items[0];
  const last = items[items.length - 1];
  if (!box.contains(document.activeElement) || document.activeElement === box) {
    e.preventDefault();
    (e.shiftKey ? last : first)?.focus();
    return;
  }
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last?.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first?.focus();
  }
}

export function check(label: string, checked: boolean, hint?: string) {
  const input = h("input", { type: "checkbox" });
  input.checked = checked;
  const el = h("label", { class: "check" }, input, h("span", {}, label, hint && h("small", {}, hint)));
  return { el, input };
}

export function select(options: [value: string, label: string][], value: string, props: Props = {}) {
  const el = h("select", props, ...options.map(([v, label]) => h("option", { value: v }, label)));
  el.value = options.some(([v]) => v === value) ? value : (options[0]?.[0] ?? "");
  return el;
}

/** Düğmeler yeniden çizildikten sonra klavye odağını seçili olana verir. */
export function refocus(group: HTMLElement) {
  group.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
}

export function segments<T extends string>(label: string, options: [T, string][], value: T, on: (v: T) => void) {
  const el = h("div", { class: "segments", role: "radiogroup", "aria-label": label });
  el.style.gridTemplateColumns = `repeat(${options.length}, 1fr)`;
  const draw = () =>
    el.replaceChildren(
      ...options.map(([v, text]) =>
        h("button", {
          type: "button",
          role: "radio",
          "aria-checked": String(v === value),
          onclick: () => {
            if (v === value) return;
            value = v;
            draw();
            refocus(el);
            on(v);
          },
        }, text),
      ),
    );
  draw();
  return el;
}

export function field(label: string, control: HTMLElement, hint?: string) {
  return h("label", { class: "field" }, h("span", {}, label), control, hint && h("small", {}, hint));
}
