// Klavye, pano ve snippet mantığı. DOM'dan bağımsızdır, testleri tests/ klasöründedir.

// xterm'in sunucu sorgularına ürettiği otomatik yanıtlar (imleç konumu, renk, fare, odak...).
// Bunlar kullanıcı girdisi değildir; yayın modunda diğer oturumlara gönderilirse
// komut satırına çöp karakter düşer.
const REPORTS = [
  /^\x1b\[[?>=]?[\d;]*[cn]$/, // cihaz bilgisi / durum
  /^\x1b\[\??\d+;\d+R$/, // imleç konumu
  /^\x1b\[\?[\d;]+\$y$/, // mod sorgusu
  /^\x1b\[[IO]$/, // odak
  /^\x1b\[<[\d;]+[Mm]$/, // SGR fare
  /^\x1b\[M[\s\S]{3}$/, // X10 fare
  /^\x1b[\]P]/, // OSC / DCS yanıtları
];

export function isTerminalReport(data: string): boolean {
  return data.charCodeAt(0) === 0x1b && REPORTS.some((r) => r.test(data));
}

type Key = Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "metaKey" | "altKey">;

/**
 * Webview'in kendi kısayolları: yenile, yazdır, bul, kaydet... Yenileme açık oturumları
 * ekrandan sildiği için bunlar hiçbir zaman webview'e bırakılmaz.
 * Kopyala, yapıştır, kes, tümünü seç ve geri al serbesttir.
 */
export function isBrowserShortcut(e: Key): boolean {
  if (["F3", "F5", "F7", "F12"].includes(e.key)) return true;
  if (e.altKey) return !e.ctrlKey && (e.key === "ArrowLeft" || e.key === "ArrowRight"); // geri / ileri
  return (e.ctrlKey || e.metaKey) && /^Key[BDEFGHJLNOPRSTUW]$/.test(e.code);
}

/**
 * Ctrl+C metin seçiliyken kopyalar, değilse sunucuya gider (komutu durdurur).
 * Ctrl+V yalnızca ayar açıksa yapıştırır; vim'de Ctrl+V gerekir. macOS'ta Cmd kullanılır.
 */
export function clipboardKey(
  e: Key & { shiftKey: boolean },
  o: { selection: boolean; ctrlVPaste: boolean; mac: boolean },
): "copy" | "paste" | null {
  if (e.altKey || e.shiftKey) return null;
  if (o.mac && e.metaKey && !e.ctrlKey) {
    if (e.code === "KeyC" && o.selection) return "copy";
    return e.code === "KeyV" ? "paste" : null;
  }
  if (!e.ctrlKey || e.metaKey) return null;
  if (e.code === "KeyC" && o.selection) return "copy";
  return e.code === "KeyV" && o.ctrlVPaste ? "paste" : null;
}

/** Satır sonu içeren metin komutu hemen çalıştırabilir. Yayın modunda her zaman sorulur. */
export function pasteNeedsConfirm(text: string, o: { confirm: boolean; broadcast: boolean }): boolean {
  return /[\r\n]/.test(text) && (o.confirm || o.broadcast);
}

/** Boşlukla ayrılan her kelime alanlardan birinde geçmeli. Türkçe harfler sadeleştirilir. */
export function matches(query: string, fields: string[]): boolean {
  const hay = fold(fields.join(" "));
  return fold(query).split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

export function fold(s: string): string {
  return s
    .replace(/[ıİ]/g, "i")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

const VARIABLE = /\{\{\s*([\p{L}\p{N}_.-]+)\s*\}\}/gu;

/** Snippet içindeki {{değişken}} adları, ilk geçtikleri sırayla */
export function snippetVariables(command: string): string[] {
  return [...new Set([...command.matchAll(VARIABLE)].map((m) => m[1]))];
}

export function fillSnippet(command: string, values: Record<string, string>): string {
  return command.replace(VARIABLE, (all, name: string) => (Object.hasOwn(values, name) ? values[name] : all));
}

export interface Match { start: number; length: number; color: string }

/** Satırdaki vurgulanacak kelimeler. Yalnızca tam kelimeler eşleşir, çakışmada ilk kural geçerlidir. */
export function findHighlights(line: string, rules: { word: string; color: string }[]): Match[] {
  const out: Match[] = [];
  const isWord = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_]/u.test(c);
  // Uzunluğu değiştirmeyen küçültme: konumlar terminal sütunlarıyla eşleşmeli.
  const lower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const hay = lower(line);
  for (const { word, color } of rules) {
    const needle = lower(word);
    if (!needle) continue;
    for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) {
      const end = i + needle.length;
      const partial =
        (isWord(needle[0]) && isWord(hay[i - 1])) || (isWord(needle[needle.length - 1]) && isWord(hay[end]));
      if (!partial && !out.some((m) => i < m.start + m.length && end > m.start)) {
        out.push({ start: i, length: needle.length, color });
      }
    }
  }
  return out;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export function parentPath(path: string): string {
  const i = path.replace(/\/+$/, "").lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

export function joinPath(dir: string, name: string): string {
  return `${dir.replace(/\/+$/, "")}/${name}`;
}

/** Kabuğun bildirdiği klasör (OSC 7): file://makine/yol */
export function osc7Path(data: string): string | null {
  const m = /^file:\/\/[^/]*(\/.*)$/.exec(data);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

const OSC52_LIMIT = 1024 * 1024;

/**
 * OSC 52 ile programın panoya yazmak istediği metin. "c;BASE64" biçimindedir.
 * Panoyu okuma isteği ("?") ve panoyu boşaltma her zaman reddedilir: sunucu panoyu okuyamaz.
 */
export function parseOsc52(data: string): string | null {
  const i = data.indexOf(";");
  if (i < 0) return null;
  const payload = data.slice(i + 1);
  if (!payload || payload === "?" || payload.length > (OSC52_LIMIT * 4) / 3 + 4) return null;
  try {
    const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text || null;
  } catch {
    return null; // geçersiz base64 ya da UTF-8
  }
}
