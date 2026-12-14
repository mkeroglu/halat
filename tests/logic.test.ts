import test from "node:test";
import assert from "node:assert/strict";
import {
  clipboardKey, fillSnippet, parseOsc52, findHighlights, formatBytes, joinPath, osc7Path, parentPath,
  pasteNeedsConfirm, snippetVariables,
} from "../src/input.ts";
import { ACTIONS, actionFor, allowed, combo, conflict } from "../src/keys.ts";
import { effective, fontStack, normalize } from "../src/prefs.ts";
import { findScheme, SCHEMES, validScheme } from "../src/schemes.ts";

const key = (code: string, o = {}) => ({
  code, key: code, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...o,
});

test("Ctrl+C yalnızca seçim varsa kopyalar, yoksa komutu durdurur", () => {
  const ctrlC = key("KeyC", { ctrlKey: true });
  const opts = { selection: true, ctrlVPaste: false, mac: false };
  assert.equal(clipboardKey(ctrlC, opts), "copy");
  assert.equal(clipboardKey(ctrlC, { ...opts, selection: false }), null);
  assert.equal(clipboardKey(key("KeyV", { ctrlKey: true }), opts), null);
  assert.equal(clipboardKey(key("KeyV", { ctrlKey: true }), { ...opts, ctrlVPaste: true }), "paste");
  assert.equal(clipboardKey(key("KeyC", { metaKey: true }), { ...opts, mac: true }), "copy");
  assert.equal(clipboardKey(key("KeyC"), opts), null);
});

test("çok satırlı yapıştırma onay ister, yayında her zaman", () => {
  assert.equal(pasteNeedsConfirm("ls", { confirm: true, broadcast: true }), false);
  assert.equal(pasteNeedsConfirm("ls\n", { confirm: true, broadcast: false }), true);
  assert.equal(pasteNeedsConfirm("a\rb", { confirm: false, broadcast: false }), false);
  assert.equal(pasteNeedsConfirm("a\nb", { confirm: false, broadcast: true }), true);
});

test("kısayollar klavye düzeninden bağımsızdır, kabuk tuşlarını çalamaz", () => {
  assert.equal(combo(key("KeyP", { key: "ğ", ctrlKey: true, shiftKey: true })), "Ctrl+Shift+P");
  assert.equal(combo(key("ControlLeft", { key: "Control", ctrlKey: true })), null);
  assert.equal(actionFor(key("KeyP", { ctrlKey: true, shiftKey: true }), {}), "palette");
  assert.equal(actionFor(key("F2"), { palette: "F2" }), "palette");
  assert.equal(actionFor(key("KeyP", { ctrlKey: true, shiftKey: true }), { palette: "F2" }), null);
  for (const bad of ["Ctrl+C", "A", "Shift+A", "Alt+B", "ArrowUp", "Enter"]) assert.equal(allowed(bad), false, bad);
  for (const ok of ["Ctrl+Shift+C", "F2", "Meta+K", "Ctrl+Tab", "Alt+ArrowUp", "Ctrl+Alt+X"]) assert.equal(allowed(ok), true, ok);
  assert.equal(conflict("palette", "Ctrl+Shift+N", {}), "newHost");
  const defaults = Object.values(ACTIONS).map((a) => a.keys);
  assert.equal(new Set(defaults).size, defaults.length, "varsayılanlar çakışmaz");
  assert.ok(defaults.every(allowed));
});

test("ayarlar: genel < grup < sunucu", () => {
  const p = normalize({ appearance: { fontSize: 15 }, groups: { Prod: { scheme: "dracula", production: true } } });
  assert.equal(effective(p).scheme, "auto");
  const e = effective(p, { group: "Prod", overrides: { scheme: "nord" } });
  assert.deepEqual([e.scheme, e.fontSize, e.production], ["nord", 15, true]);
  assert.equal(effective(p, { group: "Prod", overrides: { production: false } }).production, false);
  assert.equal(effective(p, { group: "constructor", overrides: null }).production, false);
});

test("bozuk ya da düşmanca ayarlar zararsız hale gelir", () => {
  for (const junk of [null, 5, "x", [], { appearance: 3, snippets: {}, layouts: [1], groups: [], shortcuts: "x" }]) {
    assert.equal(normalize(junk, 16).appearance.fontSize, 16);
  }
  const p = normalize({
    appearance: { fontSize: 9999, scrollback: -1 },
    shortcuts: { copy: "Ctrl+C", yok: "F2", lock: "F9" },
    customSchemes: [{ id: "x", name: "x", background: "url(http://x)", ansi: [] }],
    highlights: [{ word: "x", color: "red;background:url(x)" }, { word: "ok", color: "#ffffff" }],
    layouts: [{ id: "1", name: "a", tabs: [{ t: "split", ratio: 9, a: { t: "leaf", target: { kind: "local" } }, b: {} }] }],
  });
  assert.deepEqual([p.appearance.fontSize, p.appearance.scrollback], [32, 100]);
  assert.deepEqual(p.shortcuts, { lock: "F9" });
  assert.equal(p.customSchemes.length, 0);
  assert.deepEqual(p.highlights, [{ word: "ok", color: "#ffffff" }]);
  assert.deepEqual(p.layouts[0].tabs, [{ t: "leaf", target: { kind: "local" } }]);
  assert.deepEqual(normalize(JSON.parse(JSON.stringify(p))), p, "kaydet ve oku aynı sonucu verir");
  assert.ok(!fontStack('x"; background: url(y)').includes(";"));
});

test("renk şemaları eksiksizdir", () => {
  for (const s of SCHEMES) assert.ok(validScheme(s), s.id);
  assert.equal(findScheme("auto", [], "dark").id, "halat-dark");
  assert.equal(findScheme("silinmiş", [], "light").id, "halat-light");
  assert.equal(findScheme("auto", [], "pink").id, "halat-pink");
});

test("snippet değişkenleri", () => {
  const cmd = "oc get pods -n {{ namespace }} | grep {{ad}} # {{namespace}} ${X} {{}}";
  assert.deepEqual(snippetVariables(cmd), ["namespace", "ad"]);
  assert.equal(
    fillSnippet(cmd, { namespace: "$& test", ad: "{{ad}}" }),
    "oc get pods -n $& test | grep {{ad}} # $& test ${X} {{}}",
  );
});

test("vurgulama yalnızca tam kelimeleri bulur ve çakışmaz", () => {
  const rules = [{ word: "WARNING", color: "1" }, { word: "warn", color: "2" }, { word: "[err]", color: "3" }];
  assert.deepEqual(findHighlights("Warning: warn forewarned [ERR]x", rules), [
    { start: 0, length: 7, color: "1" },
    { start: 9, length: 4, color: "2" },
    { start: 25, length: 5, color: "3" },
  ]);
  assert.equal(findHighlights("İİ ERROR", [{ word: "error", color: "" }])[0].start, 3);
});

test("yol ve boyut yardımcıları", () => {
  assert.deepEqual([parentPath("/a/b"), parentPath("/a"), parentPath("/"), parentPath("/a/b/")], ["/a", "/", "/", "/a"]);
  assert.deepEqual([joinPath("/", "a"), joinPath("/x/", "a")], ["/a", "/x/a"]);
  assert.equal(osc7Path("file://host/home/u/%C3%B6rnek"), "/home/u/örnek");
  assert.equal(osc7Path("http://x/y"), null);
  assert.equal(osc7Path("file://host/%zz"), null);
  assert.deepEqual([formatBytes(5), formatBytes(1536), formatBytes(50 * 1024 ** 3)], ["5 B", "1.5 KB", "50 GB"]);
});

test("OSC 52: program panoya yazabilir, okuyamaz", () => {
  const b64 = (t: string) => Buffer.from(t, "utf8").toString("base64");
  assert.equal(parseOsc52(`c;${b64("kopya ğüş")}`), "kopya ğüş");
  assert.equal(parseOsc52(`;${b64("x")}`), "x");
  for (const bad of ["c;?", "c;", "c", "c;!!!", `c;${Buffer.from([0xff, 0xfe]).toString("base64")}`]) {
    assert.equal(parseOsc52(bad), null, bad);
  }
  assert.equal(parseOsc52(`c;${"A".repeat(2_000_000)}`), null, "çok büyük");
});

test("yeni ayarların varsayılanları", () => {
  const p = normalize(null);
  assert.deepEqual([p.layout, p.mouseSelect, p.osc52], ["classic", "text", true]);
  const q = normalize({ layout: "cards", mouseSelect: "program", osc52: false });
  assert.deepEqual([q.layout, q.mouseSelect, q.osc52], ["cards", "program", false]);
  assert.equal(normalize({ layout: "x" }).layout, "classic");
});

import { newer } from "../src/update.ts";

test("sürüm karşılaştırma", () => {
  assert.equal(newer("v0.10.0", "0.9.9"), true);
  assert.equal(newer("0.5.0", "0.5.0"), false);
  assert.equal(newer("v0.4.2", "0.5.0"), false);
  assert.equal(newer("1.0.0-rc1", "0.9.0"), true);
});
