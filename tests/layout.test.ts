import test from "node:test";
import assert from "node:assert/strict";
import { compute, leaf, leaves, neighbor, removeLeaf, splitLeaf, GAP, type Node } from "../src/layout.ts";
import { isBrowserShortcut, isTerminalReport, matches } from "../src/input.ts";

const area = { x: 0, y: 0, w: 1006, h: 606 };

test("bölme alanı boşluksuz paylaştırır", () => {
  let t: Node = leaf("a");
  t = splitLeaf(t, "a", "row", "b");
  t = splitLeaf(t, "b", "col", "c");
  const { panes, dividers } = compute(t, area);
  assert.deepEqual(panes.get("a"), { x: 0, y: 0, w: 500, h: 606 });
  assert.deepEqual(panes.get("b"), { x: 500 + GAP, y: 0, w: 500, h: 300 });
  assert.deepEqual(panes.get("c"), { x: 500 + GAP, y: 300 + GAP, w: 500, h: 300 });
  assert.equal(dividers.length, 2);
});

test("panel kapanınca kardeşi alanı devralır", () => {
  let t: Node | null = splitLeaf(leaf("a"), "a", "row", "b");
  t = removeLeaf(t, "a");
  assert.deepEqual(leaves(t!), ["b"]);
  assert.equal(removeLeaf(t!, "b"), null);
});

test("yön tuşları doğru komşuyu bulur", () => {
  let t: Node = splitLeaf(leaf("a"), "a", "row", "b");
  t = splitLeaf(t, "b", "col", "c");
  const { panes } = compute(t, area);
  assert.equal(neighbor(panes, "c", "left"), "a");
  assert.equal(neighbor(panes, "c", "up"), "b");
  assert.equal(neighbor(panes, "a", "left"), null);
});

test("terminal raporları yayınlanmaz, kullanıcı tuşları yayınlanır", () => {
  for (const r of ["\x1b[?1;2c", "\x1b[12;40R", "\x1b]11;rgb:00/00/00\x07", "\x1b[I", "\x1b[<0;1;1M"]) {
    assert.equal(isTerminalReport(r), true, JSON.stringify(r));
  }
  for (const k of ["a", "\r", "\x1b", "\x1b[A", "\x1b[1;5C", "\x1b[200~ls\x1b[201~", "\x03"]) {
    assert.equal(isTerminalReport(k), false, JSON.stringify(k));
  }
});

test("arama Türkçe harfleri ve çoklu kelimeyi anlar", () => {
  assert.equal(matches("odeme db", ["Ödeme", "prod-db01"]), true);
  assert.equal(matches("ISTANBUL", ["İstanbul"]), true);
  assert.equal(matches("test", ["prod"]), false);
});

test("webview kısayolları engellenir, düzenleme kısayolları serbesttir", () => {
  const key = (code: string, o = {}) => ({ code, key: code, ctrlKey: false, metaKey: false, altKey: false, ...o });
  for (const k of [key("F5"), key("KeyR", { ctrlKey: true }), key("KeyP", { ctrlKey: true }), key("ArrowLeft", { altKey: true })]) {
    assert.equal(isBrowserShortcut(k), true, k.code);
  }
  for (const k of [key("KeyC", { ctrlKey: true }), key("KeyV", { ctrlKey: true }), key("KeyA", { metaKey: true }), key("KeyR")]) {
    assert.equal(isBrowserShortcut(k), false, k.code);
  }
});
