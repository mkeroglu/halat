import type { ITheme } from "@xterm/xterm";

export const TERMINAL_FONT = '"JetBrains Mono", "Cascadia Mono", "DejaVu Sans Mono", monospace';

export const terminalTheme: ITheme = {
  background: "#0b1118",
  foreground: "#d5dee7",
  cursor: "#e6b469",
  cursorAccent: "#0b1118",
  selectionBackground: "#31506e",
  black: "#1c2733",
  red: "#ee6f6a",
  green: "#7cc98f",
  yellow: "#e6b469",
  blue: "#67a5ee",
  magenta: "#b594ee",
  cyan: "#5cc0c7",
  white: "#c3cfda",
  brightBlack: "#6b7d90",
  brightRed: "#ff918b",
  brightGreen: "#9be0aa",
  brightYellow: "#f5cd8d",
  brightBlue: "#8fc0fb",
  brightMagenta: "#cfb5fb",
  brightCyan: "#86dde2",
  brightWhite: "#f3f7fa",
};

/** Sunucu renkleri. Ör. üretim için kırmızı, test için yeşil. */
export const COLORS: Record<string, { label: string; value: string }> = {
  "": { label: "Yok", value: "#6b7d90" },
  red: { label: "Kırmızı", value: "#ee6f6a" },
  amber: { label: "Sarı", value: "#e6b469" },
  green: { label: "Yeşil", value: "#7cc98f" },
  teal: { label: "Turkuaz", value: "#5cc0c7" },
  blue: { label: "Mavi", value: "#67a5ee" },
  violet: { label: "Mor", value: "#b594ee" },
};

export const hostColor = (name: string) => (COLORS[name] ?? COLORS[""]).value;
