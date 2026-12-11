// Terminal renk şemaları. Sıra: arka plan, yazı, imleç, seçim, 8 normal ve 8 parlak renk.
export interface Scheme {
  id: string;
  name: string;
  background: string;
  foreground: string;
  cursor: string;
  selection: string;
  ansi: string[];
}

const make = (id: string, name: string, base: string, ansi: string): Scheme => {
  const [background, foreground, cursor, selection] = base.split(" ");
  return { id, name, background, foreground, cursor, selection, ansi: ansi.split(" ") };
};

export const SCHEMES: Scheme[] = [
  make("halat-dark", "Halat Dark", "#0b1118 #d5dee7 #e6b469 #31506e",
    "#1c2733 #ee6f6a #7cc98f #e6b469 #67a5ee #b594ee #5cc0c7 #c3cfda #6b7d90 #ff918b #9be0aa #f5cd8d #8fc0fb #cfb5fb #86dde2 #f3f7fa"),
  make("halat-light", "Halat Light", "#f8f6f1 #24303c #a36a1c #cfdceb",
    "#24303c #b93632 #2c7a45 #8f6000 #2463b4 #7a47b8 #14737b #8a94a0 #5c6976 #cf4a45 #38904f #a67410 #3a78cc #9060cc #238992 #4a5661"),
  make("halat-pink", "Halat Pink", "#fff0f6 #4a1630 #d6336c #f8c3d8",
    "#4a1630 #c2255c #2b8a3e #a85100 #1864ab #9c36b5 #0b7285 #868e96 #8f4f6d #e64980 #2f9e44 #c25a00 #1c7ed6 #ae3ec9 #0c8599 #5c4651"),
  make("pink-night", "Pink Night", "#2a0f1f #ffe3ef #ff7eb6 #6b2a4b",
    "#3d1a2d #ff6b8b #8ce99a #ffd43b #74c0fc #f783ac #66d9e8 #f3d9e5 #a8718c #ff8fa3 #b2f2bb #ffe066 #a5d8ff #faa2c1 #99e9f2 #ffffff"),
  make("dracula", "Dracula", "#282a36 #f8f8f2 #f8f8f2 #44475a",
    "#21222c #ff5555 #50fa7b #f1fa8c #bd93f9 #ff79c6 #8be9fd #f8f8f2 #6272a4 #ff6e6e #69ff94 #ffffa5 #d6acff #ff92df #a4ffff #ffffff"),
  make("nord", "Nord", "#2e3440 #d8dee9 #d8dee9 #4c566a",
    "#3b4252 #bf616a #a3be8c #ebcb8b #81a1c1 #b48ead #88c0d0 #e5e9f0 #616e88 #bf616a #a3be8c #ebcb8b #81a1c1 #b48ead #8fbcbb #eceff4"),
  make("catppuccin-mocha", "Catppuccin Mocha", "#1e1e2e #cdd6f4 #f5e0dc #585b70",
    "#45475a #f38ba8 #a6e3a1 #f9e2af #89b4fa #f5c2e7 #94e2d5 #bac2de #6c7086 #f38ba8 #a6e3a1 #f9e2af #89b4fa #f5c2e7 #94e2d5 #a6adc8"),
  make("gruvbox-dark", "Gruvbox Dark", "#282828 #ebdbb2 #ebdbb2 #504945",
    "#282828 #cc241d #98971a #d79921 #458588 #b16286 #689d6a #a89984 #928374 #fb4934 #b8bb26 #fabd2f #83a598 #d3869b #8ec07c #ebdbb2"),
  make("solarized-dark", "Solarized Dark", "#002b36 #93a1a1 #93a1a1 #0f4a59",
    "#073642 #dc322f #859900 #b58900 #268bd2 #d33682 #2aa198 #eee8d5 #586e75 #cb4b16 #859900 #b58900 #839496 #6c71c4 #93a1a1 #fdf6e3"),
  make("solarized-light", "Solarized Light", "#fdf6e3 #586e75 #586e75 #e0d9c0",
    "#073642 #dc322f #859900 #b58900 #268bd2 #d33682 #2aa198 #93a1a1 #657b83 #cb4b16 #859900 #b58900 #839496 #6c71c4 #2aa198 #586e75"),
  make("one-dark", "One Dark", "#282c34 #abb2bf #528bff #3e4451",
    "#3f4451 #e06c75 #98c379 #e5c07b #61afef #c678dd #56b6c2 #d7dae0 #5c6370 #ff7b86 #b1e18b #efb074 #67cdff #e48bff #63d4e0 #ffffff"),
  make("tokyo-night", "Tokyo Night", "#1a1b26 #c0caf5 #c0caf5 #33467c",
    "#15161e #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #a9b1d6 #565f89 #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #c0caf5"),
];

export const ANSI_NAMES = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;

const HEX = /^#[0-9a-f]{6}$/i;

/** İçe aktarılan şema yalnızca beklenen renkleri taşıyabilir. */
export function validScheme(v: unknown): v is Scheme {
  const s = v as Scheme;
  return (
    !!s && typeof s.id === "string" && typeof s.name === "string" && Array.isArray(s.ansi) && s.ansi.length === 16 &&
    [s.background, s.foreground, s.cursor, s.selection, ...s.ansi].every((c) => typeof c === "string" && HEX.test(c))
  );
}

export type ThemeKind = "dark" | "light" | "pink";

/** "auto" ve silinmiş şemalar arayüz temasının Halat şemasına döner. */
export function findScheme(id: string, custom: Scheme[], theme: ThemeKind): Scheme {
  const all = [...SCHEMES, ...custom];
  return all.find((s) => s.id === id) ?? all.find((s) => s.id === `halat-${theme}`)!;
}
