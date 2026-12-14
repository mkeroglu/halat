import { L } from "./i18n.ts";

// Değiştirilebilir kısayollar. Harfler klavye düzeninden bağımsız olsun diye e.code kullanılır.
export const ACTIONS = {
  palette: { keys: "Ctrl+Shift+P", label: L("Hızlı bağlan", "Quick connect") },
  newHost: { keys: "Ctrl+Shift+N", label: L("Yeni sunucu", "New host") },
  localTerminal: { keys: "Ctrl+Shift+T", label: L("Yerel terminal", "Local terminal") },
  splitRight: { keys: "Ctrl+Shift+D", label: L("Sağa böl", "Split right") },
  splitDown: { keys: "Ctrl+Shift+E", label: L("Aşağı böl", "Split down") },
  closePane: { keys: "Ctrl+Shift+W", label: L("Paneli kapat", "Close pane") },
  zoom: { keys: "Ctrl+Shift+Z", label: L("Paneli büyüt veya küçült", "Zoom pane in or out") },
  paneToTab: { keys: "Ctrl+Shift+M", label: L("Paneli yeni sekmeye taşı", "Move pane to a new tab") },
  broadcast: { keys: "Ctrl+Shift+B", label: L("Tüm panellere yaz", "Type in all panes") },
  focusLeft: { keys: "Alt+ArrowLeft", label: L("Soldaki panel", "Pane on the left") },
  focusRight: { keys: "Alt+ArrowRight", label: L("Sağdaki panel", "Pane on the right") },
  focusUp: { keys: "Alt+ArrowUp", label: L("Üstteki panel", "Pane above") },
  focusDown: { keys: "Alt+ArrowDown", label: L("Alttaki panel", "Pane below") },
  nextTab: { keys: "Ctrl+Tab", label: L("Sonraki sekme", "Next tab") },
  prevTab: { keys: "Ctrl+Shift+Tab", label: L("Önceki sekme", "Previous tab") },
  copy: { keys: "Ctrl+Shift+C", label: L("Kopyala", "Copy") },
  paste: { keys: "Ctrl+Shift+V", label: L("Yapıştır", "Paste") },
  find: { keys: "Ctrl+Shift+F", label: L("Terminalde ara", "Find in terminal") },
  fontBigger: { keys: "Ctrl+Shift+ArrowUp", label: L("Yazıyı büyüt", "Larger text") },
  fontSmaller: { keys: "Ctrl+Shift+ArrowDown", label: L("Yazıyı küçült", "Smaller text") },
  tools: { keys: "Ctrl+Shift+X", label: L("Araç paneli", "Tools panel") },
  sidebar: { keys: "Ctrl+Shift+S", label: L("Sunucu listesi", "Host list") },
  lock: { keys: "Ctrl+Shift+L", label: L("Kasayı kilitle", "Lock vault") },
} as const;

export type Action = keyof typeof ACTIONS;
export type Shortcuts = Partial<Record<Action, string>>;
type KeyLike = Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey">;

/** "Ctrl+Shift+P" gibi. Yalnızca değiştirici tuş basılıysa null. */
export function combo(e: KeyLike): string | null {
  if (["Control", "Shift", "Alt", "Meta", "AltGraph"].includes(e.key)) return null;
  const letter = /^(?:Key([A-Z])|Digit(\d))$/.exec(e.code);
  const key = letter ? (letter[1] ?? letter[2]) : e.code || e.key;
  if (!key) return null;
  const mods = [e.ctrlKey && "Ctrl", e.metaKey && "Meta", e.altKey && "Alt", e.shiftKey && "Shift"].filter(Boolean);
  return [...mods, key].join("+");
}

/** Kabuğun kullandığı tuşlar (Ctrl+C, harfler, oklar...) kısayol olamaz. */
export function allowed(keys: string): boolean {
  const parts = keys.split("+");
  const key = parts.pop()!;
  if (/^F\d{1,2}$/.test(key)) return true;
  if (parts.includes("Meta")) return true;
  if (parts.includes("Ctrl")) return parts.includes("Shift") || parts.includes("Alt") || key === "Tab";
  return parts.includes("Alt") && key.startsWith("Arrow");
}

export function keysFor(action: Action, custom: Shortcuts): string {
  return custom[action] ?? ACTIONS[action].keys;
}

export function actionFor(e: KeyLike, custom: Shortcuts): Action | null {
  const pressed = combo(e);
  if (!pressed) return null;
  return (Object.keys(ACTIONS) as Action[]).find((a) => keysFor(a, custom) === pressed) ?? null;
}

/** Aynı tuşa bağlı başka işlem */
export function conflict(action: Action, keys: string, custom: Shortcuts): Action | null {
  return (Object.keys(ACTIONS) as Action[]).find((a) => a !== action && keysFor(a, custom) === keys) ?? null;
}

export function pretty(keys: string): string {
  return keys.replace("ArrowLeft", "←").replace("ArrowRight", "→").replace("ArrowUp", "↑").replace("ArrowDown", "↓");
}
