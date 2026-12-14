import { ACTIONS, allowed, type Action, type Shortcuts } from "./keys.ts";
import { validScheme, type Scheme } from "./schemes.ts";

// Arayüz ayarları şifreli kasada tutulur. Yedekten gelebileceği için okunurken doğrulanır.
export interface Appearance {
  /** "auto" = arayüz temasına uyan Halat şeması */
  scheme: string;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  cursorStyle: "bar" | "block" | "underline";
  cursorBlink: boolean;
  scrollback: number;
}

/** Grup ve sunucu ayarları. Boş alan üst düzeyden gelir. */
export interface Overrides {
  scheme?: string;
  fontFamily?: string;
  fontSize?: number;
  /** Üretim: belirgin işaret, yayın ve snippet öncesi onay */
  production?: boolean;
}

export interface Highlight { word: string; color: string }
export interface Snippet { id: string; name: string; command: string }

export type SavedTarget =
  | { kind: "local" }
  | { kind: "ssh"; hostId: string };
export type SavedNode =
  | { t: "leaf"; target: SavedTarget }
  | { t: "split"; dir: "row" | "col"; ratio: number; a: SavedNode; b: SavedNode };
export interface Layout { id: string; name: string; tabs: SavedNode[] }

export interface Prefs {
  /** classic: sunucu listesi solda. cards: Termius benzeri simge çubuğu ve sunucu kartları */
  layout: "classic" | "cards";
  appearance: Appearance;
  customSchemes: Scheme[];
  copyOnSelect: boolean;
  ctrlVPaste: boolean;
  /** Fareyi kullanan programlarda (tmux, Claude Code) sürükleme: text = metin seç, program = programa gönder */
  mouseSelect: "text" | "program";
  /** Programlar OSC 52 ile panoya yazabilir (okuyamaz). */
  osc52: boolean;
  rightClick: "menu" | "paste" | "copyPaste";
  confirmPaste: boolean;
  showStats: boolean;
  highlightOn: boolean;
  highlights: Highlight[];
  shortcuts: Shortcuts;
  groups: Record<string, Overrides>;
  snippets: Snippet[];
  layouts: Layout[];
  /** Bağlantı koparsa kendiliğinden yeniden bağlan */
  autoReconnect: boolean;
  /** Kasa açılınca son açık sekmeleri geri getir */
  restoreSession: boolean;
  lastSession: SavedNode[];
  /** Haftada bir GitHub'dan yeni sürüm sor. Varsayılan kapalı: Halat kendiliğinden ağa çıkmaz. */
  updateCheck: boolean;
  lastUpdateCheck: number;
}

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, d = "", max = 200) => (typeof v === "string" ? v.slice(0, max) : d);
const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
const num = (v: unknown, d: number, min: number, max: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d;
const pick = <T extends string>(v: unknown, options: readonly T[], d: T): T =>
  options.includes(v as T) ? (v as T) : d;

export const FONT_MIN = 8;
export const FONT_MAX = 32;

export function overrides(v: unknown): Overrides {
  const o = obj(v);
  const out: Overrides = {};
  if (str(o.scheme)) out.scheme = str(o.scheme);
  if (str(o.fontFamily)) out.fontFamily = str(o.fontFamily);
  if (typeof o.fontSize === "number") out.fontSize = num(o.fontSize, 14, FONT_MIN, FONT_MAX);
  if (typeof o.production === "boolean") out.production = o.production;
  return out;
}

function savedNode(v: unknown, depth = 0): SavedNode | null {
  const n = obj(v);
  if (depth > 12) return null;
  if (n.t === "leaf") {
    const t = obj(n.target);
    if (t.kind === "ssh" && str(t.hostId)) return { t: "leaf", target: { kind: "ssh", hostId: str(t.hostId) } };
    return t.kind === "local" ? { t: "leaf", target: { kind: "local" } } : null;
  }
  if (n.t !== "split") return null;
  const a = savedNode(n.a, depth + 1);
  const b = savedNode(n.b, depth + 1);
  if (!a || !b) return a ?? b;
  return { t: "split", dir: n.dir === "col" ? "col" : "row", ratio: num(n.ratio, 0.5, 0.1, 0.9), a, b };
}

export function normalize(raw: unknown, legacyFontSize = 14, windows = false): Prefs {
  const p = obj(raw);
  const a = obj(p.appearance);
  const shortcuts: Shortcuts = {};
  for (const [k, v] of Object.entries(obj(p.shortcuts))) {
    if (k in ACTIONS && typeof v === "string" && allowed(v)) shortcuts[k as Action] = v;
  }
  const defaults = [
    { word: "ERROR", color: "#ee6f6a" },
    { word: "FAILED", color: "#ee6f6a" },
    { word: "WARNING", color: "#e6b469" },
    { word: "WARN", color: "#e6b469" },
  ];
  return {
    layout: pick(p.layout, ["classic", "cards"] as const, "classic"),
    appearance: {
      scheme: str(a.scheme, "auto") || "auto",
      fontFamily: str(a.fontFamily, "JetBrains Mono") || "JetBrains Mono",
      fontSize: num(a.fontSize, num(legacyFontSize, 14, FONT_MIN, FONT_MAX), FONT_MIN, FONT_MAX),
      lineHeight: num(a.lineHeight, 1.2, 1, 2),
      cursorStyle: pick(a.cursorStyle, ["bar", "block", "underline"] as const, "bar"),
      cursorBlink: bool(a.cursorBlink, true),
      scrollback: Math.round(num(a.scrollback, 10000, 100, 200000)),
    },
    customSchemes: arr(p.customSchemes).filter(validScheme).slice(0, 50),
    copyOnSelect: bool(p.copyOnSelect, false),
    ctrlVPaste: bool(p.ctrlVPaste, windows),
    mouseSelect: pick(p.mouseSelect, ["text", "program"] as const, "text"),
    osc52: bool(p.osc52, true),
    rightClick: pick(p.rightClick, ["menu", "paste", "copyPaste"] as const, "menu"),
    confirmPaste: bool(p.confirmPaste, true),
    showStats: bool(p.showStats, false),
    highlightOn: bool(p.highlightOn, false),
    highlights: (Array.isArray(p.highlights) ? p.highlights : defaults)
      .map((v) => ({ word: str(obj(v).word, "", 60).trim(), color: str(obj(v).color) }))
      .filter((v) => v.word && /^#[0-9a-f]{6}$/i.test(v.color))
      .slice(0, 50),
    shortcuts,
    groups: Object.fromEntries(Object.entries(obj(p.groups)).map(([k, v]) => [k, overrides(v)])),
    snippets: arr(p.snippets)
      .map((v) => ({ id: str(obj(v).id), name: str(obj(v).name), command: str(obj(v).command, "", 20000) }))
      .filter((s) => s.id && s.name && s.command),
    layouts: arr(p.layouts)
      .map((v) => ({
        id: str(obj(v).id),
        name: str(obj(v).name),
        tabs: arr(obj(v).tabs).map((t) => savedNode(t)).filter((t) => t !== null),
      }))
      .filter((l) => l.id && l.name && l.tabs.length),
    autoReconnect: bool(p.autoReconnect, true),
    restoreSession: bool(p.restoreSession, true),
    lastSession: arr(p.lastSession).map((t) => savedNode(t)).filter((t) => t !== null).slice(0, 30),
    updateCheck: bool(p.updateCheck, false),
    lastUpdateCheck: num(p.lastUpdateCheck, 0, 0, Number.MAX_SAFE_INTEGER),
  };
}

export interface Effective extends Appearance { production: boolean }

/** Genel ayar < grup < sunucu */
export function effective(p: Prefs, host?: { group: string; overrides?: unknown }): Effective {
  const group = host && Object.hasOwn(p.groups, host.group) ? p.groups[host.group] : {};
  return { ...p.appearance, production: false, ...group, ...overrides(host?.overrides) };
}

/** Yazı tipi adı CSS'e güvenli biçimde eklenir. */
export function fontStack(name: string): string {
  const clean = name.replace(/["\;{}<>]/g, "").trim();
  return `${clean ? `"${clean}", ` : ""}"JetBrains Mono", "Cascadia Mono", "DejaVu Sans Mono", monospace`;
}
