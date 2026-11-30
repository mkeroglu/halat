// Split-pane ağacı. DOM'dan bağımsız saf fonksiyonlar: kolay test edilir.
export type Dir = "row" | "col"; // row = yan yana, col = alt alta
export type Node = Leaf | Split;
export interface Leaf { t: "leaf"; id: string }
export interface Split { t: "split"; dir: Dir; ratio: number; a: Node; b: Node }
export interface Rect { x: number; y: number; w: number; h: number }
export interface Divider { split: Split; rect: Rect; area: Rect }
export type Side = "left" | "right" | "up" | "down";

export const GAP = 6;
const MIN_RATIO = 0.1;

export const leaf = (id: string): Leaf => ({ t: "leaf", id });

export function splitLeaf(n: Node, target: string, dir: Dir, newId: string): Node {
  if (n.t === "leaf") {
    return n.id === target ? { t: "split", dir, ratio: 0.5, a: n, b: leaf(newId) } : n;
  }
  n.a = splitLeaf(n.a, target, dir, newId);
  n.b = splitLeaf(n.b, target, dir, newId);
  return n;
}

/** Yaprağı siler; kardeşi boşalan alanı devralır. Son yaprak silinirse null döner. */
export function removeLeaf(n: Node, target: string): Node | null {
  if (n.t === "leaf") return n.id === target ? null : n;
  const a = removeLeaf(n.a, target);
  const b = removeLeaf(n.b, target);
  if (!a) return b;
  if (!b) return a;
  n.a = a;
  n.b = b;
  return n;
}

export function leaves(n: Node): string[] {
  return n.t === "leaf" ? [n.id] : [...leaves(n.a), ...leaves(n.b)];
}

export function compute(n: Node, area: Rect): { panes: Map<string, Rect>; dividers: Divider[] } {
  const panes = new Map<string, Rect>();
  const dividers: Divider[] = [];
  const walk = (node: Node, r: Rect) => {
    if (node.t === "leaf") {
      panes.set(node.id, r);
      return;
    }
    if (node.dir === "row") {
      const w = Math.max(0, r.w - GAP);
      const aw = Math.round(w * node.ratio);
      walk(node.a, { ...r, w: aw });
      dividers.push({ split: node, rect: { x: r.x + aw, y: r.y, w: GAP, h: r.h }, area: r });
      walk(node.b, { ...r, x: r.x + aw + GAP, w: w - aw });
    } else {
      const h = Math.max(0, r.h - GAP);
      const ah = Math.round(h * node.ratio);
      walk(node.a, { ...r, h: ah });
      dividers.push({ split: node, rect: { x: r.x, y: r.y + ah, w: r.w, h: GAP }, area: r });
      walk(node.b, { ...r, y: r.y + ah + GAP, h: h - ah });
    }
  };
  walk(n, area);
  return { panes, dividers };
}

export function clampRatio(v: number): number {
  return Math.min(1 - MIN_RATIO, Math.max(MIN_RATIO, v));
}

/** Verilen yönde, kenarı en çok örtüşen en yakın komşu paneli bulur. */
export function neighbor(panes: Map<string, Rect>, from: string, side: Side): string | null {
  const f = panes.get(from);
  if (!f) return null;
  let best: string | null = null;
  let bestScore = Infinity;
  for (const [id, r] of panes) {
    if (id === from) continue;
    const horizontal = side === "left" || side === "right";
    const dist =
      side === "left" ? f.x - (r.x + r.w)
      : side === "right" ? r.x - (f.x + f.w)
      : side === "up" ? f.y - (r.y + r.h)
      : r.y - (f.y + f.h);
    const overlap = horizontal
      ? Math.min(f.y + f.h, r.y + r.h) - Math.max(f.y, r.y)
      : Math.min(f.x + f.w, r.x + r.w) - Math.max(f.x, r.x);
    if (dist < 0 || overlap <= 0) continue;
    const score = dist * 10000 - overlap;
    if (score < bestScore) {
      bestScore = score;
      best = id;
    }
  }
  return best;
}
