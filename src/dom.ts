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

export function modal(title: string, cls = "", onClose?: () => void): Modal {
  const previous = document.activeElement as HTMLElement | null;
  const body = h("div", { class: "modal-body" });
  const close = () => {
    if (!back.isConnected) return;
    back.remove();
    window.removeEventListener("keydown", onKey, true);
    onClose?.();
    if (!document.querySelector(".backdrop")) previous?.focus();
  };
  // Dinleyici window'da: içerik yenilenip odak kaybolsa da Esc ve Tab çalışır.
  const onKey = (e: KeyboardEvent) => {
    if (!back.isConnected) {
      window.removeEventListener("keydown", onKey, true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "Tab") trapFocus(e, box);
  };
  const box = h(
    "div",
    { class: `modal ${cls}`, role: "dialog", "aria-modal": "true", "aria-label": title },
    h("header", {}, h("h2", {}, title), iconButton("close", "Kapat", close)),
    body,
  );
  const back = h("div", { class: "backdrop", onmousedown: (e: MouseEvent) => e.target === back && close() }, box);
  window.addEventListener("keydown", onKey, true);
  document.body.append(back);
  return { body, close };
}

function trapFocus(e: KeyboardEvent, box: HTMLElement) {
  const items = [...box.querySelectorAll<HTMLElement>("button, input, select")].filter(
    (el) => !el.hasAttribute("disabled") && el.offsetParent,
  );
  const first = items[0];
  const last = items[items.length - 1];
  if (!box.contains(document.activeElement)) {
    e.preventDefault();
    first?.focus();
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

export function field(label: string, control: HTMLElement, hint?: string) {
  return h("label", { class: "field" }, h("span", {}, label), control, hint && h("small", {}, hint));
}
