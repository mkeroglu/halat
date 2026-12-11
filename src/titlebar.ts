// Pencereyle aynı renkte başlık çubuğu: küçült, büyüt ve kapat düğmeleri.
// İşletim sisteminin çubuğu Ayarlar > Genel'den seçilebilir.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { h } from "./dom";
import { L } from "./i18n";
import { nativeFrame } from "./theme";

const win = getCurrentWindow();

const ICONS = {
  minimize: "M3 8h10",
  maximize: "M3.5 3.5h9v9h-9z",
  restore: "M5.5 5.5h7v7h-7zM3.5 10.5v-7h7",
  close: "M4 4l8 8M12 4l-8 8",
};

function button(kind: keyof typeof ICONS, label: string, run: () => void, cls = "") {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", ICONS[kind]);
  svg.append(p);
  const b = h("button", { type: "button", class: `win-btn ${cls}`, title: label, "aria-label": label, onclick: run }, svg);
  // Düğmeye basmak pencereyi sürüklemeye başlamasın.
  b.addEventListener("mousedown", (e) => e.stopPropagation());
  return b;
}

/** Küçült, büyüt/geri al, kapat. Her çağrı yeni bir düğme grubu üretir. */
export function windowControls(): HTMLElement {
  const max = button("maximize", L("Büyüt", "Maximize"), () => void win.toggleMaximize());
  const update = async () => {
    const maximized = await win.isMaximized().catch(() => false);
    const path = max.querySelector("path")!;
    path.setAttribute("d", maximized ? ICONS.restore : ICONS.maximize);
    const label = maximized ? L("Geri al", "Restore") : L("Büyüt", "Maximize");
    max.title = label;
    max.setAttribute("aria-label", label);
  };
  void update();
  void win.onResized(() => void update());
  return h(
    "div",
    { class: "win-controls" },
    button("minimize", L("Küçült", "Minimize"), () => void win.minimize()),
    max,
    button("close", L("Kapat", "Close"), () => void win.close(), "close"),
  );
}

/** Elemanı sürükleme alanı yapar; çift tık pencereyi büyütür. Çocuk düğmeler etkilenmez. */
export function dragRegion<T extends HTMLElement>(el: T): T {
  el.setAttribute("data-tauri-drag-region", "");
  return el;
}

export async function applyFrame() {
  const native = nativeFrame();
  document.documentElement.classList.toggle("native-frame", native);
  await win.setDecorations(native).catch(() => {});
}

/** Açık oturum varken pencere kapatılmadan önce sorar (kendi düğmemiz ve sistem düğmesi). */
export function confirmClose(hasSessions: () => boolean, ask: () => Promise<boolean>) {
  let asking = false;
  void win.onCloseRequested(async (e) => {
    if (!hasSessions()) return;
    e.preventDefault();
    if (asking) return;
    asking = true;
    try {
      if (await ask()) await win.destroy();
    } finally {
      asking = false;
    }
  });
}
