// Her metin Türkçe ve İngilizce yan yana yazılır; eksik çeviri anahtarı olamaz.
// Dil gizli değildir ve kilit ekranında da gerekir, bu yüzden localStorage'da tutulur.
export type Lang = "tr" | "en";

function initial(): Lang {
  try {
    const saved = localStorage.getItem("halat.lang");
    if (saved === "tr" || saved === "en") return saved;
    return navigator.language.toLowerCase().startsWith("tr") ? "tr" : "en";
  } catch {
    return "tr"; // testler (tarayıcı dışı)
  }
}

export const lang: Lang = initial();

export const L = (tr: string, en: string): string => (lang === "tr" ? tr : en);

/** Metinler sayfa açılırken seçildiği için dil, sayfa yenilenince değişir. */
export function saveLang(next: Lang) {
  localStorage.setItem("halat.lang", next);
}
