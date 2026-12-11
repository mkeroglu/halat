import type { ITheme } from "@xterm/xterm";
import { L } from "./i18n";
import { ANSI_NAMES, type Scheme, type ThemeKind } from "./schemes";

export type UiTheme = ThemeKind | "system";

const media = matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

// Arayüz teması ve pencere çerçevesi kilit ekranında da gerekir, gizli değildir.

/** true: işletim sisteminin başlık çubuğu. false: Halat'ın kendi çubuğu (varsayılan). */
export function nativeFrame(): boolean {
  return localStorage.getItem("halat.frame") === "native";
}

export function setNativeFrame(native: boolean) {
  localStorage.setItem("halat.frame", native ? "native" : "custom");
}

export function uiTheme(): UiTheme {
  const t = localStorage.getItem("halat.theme");
  return t === "light" || t === "pink" || t === "system" ? t : "dark";
}

export function themeKind(): ThemeKind {
  const t = uiTheme();
  if (t !== "system") return t;
  return media.matches ? "dark" : "light";
}

export function applyUiTheme(next?: UiTheme) {
  if (next) localStorage.setItem("halat.theme", next);
  document.documentElement.dataset.theme = themeKind();
  for (const l of listeners) l();
}

/** Koyu/açık değişince çağrılır ("auto" şema kullanan terminaller için). */
export function onThemeChange(f: () => void) {
  listeners.add(f);
}

media.addEventListener("change", () => applyUiTheme());

export function toXterm(s: Scheme): ITheme {
  const theme: ITheme = {
    background: s.background,
    foreground: s.foreground,
    cursor: s.cursor,
    cursorAccent: s.background,
    selectionBackground: s.selection,
  };
  ANSI_NAMES.forEach((name, i) => (theme[name] = s.ansi[i]));
  return theme;
}

/** Sunucu renkleri. Ör. üretim için kırmızı, test için yeşil. */
export const COLORS: Record<string, { label: string; value: string }> = {
  "": { label: L("Yok", "None"), value: "#6b7d90" },
  red: { label: L("Kırmızı", "Red"), value: "#ee6f6a" },
  amber: { label: L("Sarı", "Amber"), value: "#e6b469" },
  green: { label: L("Yeşil", "Green"), value: "#7cc98f" },
  teal: { label: L("Turkuaz", "Teal"), value: "#5cc0c7" },
  blue: { label: L("Mavi", "Blue"), value: "#67a5ee" },
  violet: { label: L("Mor", "Violet"), value: "#b594ee" },
};

export const hostColor = (name: string) => (Object.hasOwn(COLORS, name) ? COLORS[name] : COLORS[""]).value;
