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

/**
 * Webview'in kendi kısayolları: yenile, yazdır, bul, kaydet... Yenileme açık oturumları
 * ekrandan sildiği için bunlar hiçbir zaman webview'e bırakılmaz.
 * Kopyala, yapıştır, kes, tümünü seç ve geri al serbesttir.
 */
export function isBrowserShortcut(e: Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "metaKey" | "altKey">): boolean {
  if (["F3", "F5", "F7", "F12"].includes(e.key)) return true;
  if (e.altKey) return !e.ctrlKey && (e.key === "ArrowLeft" || e.key === "ArrowRight"); // geri / ileri
  return (e.ctrlKey || e.metaKey) && /^Key[BDEFGHJLNOPRSTUW]$/.test(e.code);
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
    .replace(/[̀-ͯ]/g, "");
}
