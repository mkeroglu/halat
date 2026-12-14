// Yeni sürüm denetimi. Yalnızca kullanıcı isterse ya da açıkça açtıysa haftada bir çalışır;
// GitHub'a yalnızca sürüm sorusu gider, başka bilgi gönderilmez. Kurulum kullanıcıya bırakılır.
import { L } from "./i18n.ts";

export const RELEASES = "https://github.com/mkeroglu/halat/releases";
const LATEST = "https://api.github.com/repos/mkeroglu/halat/releases/latest";
export const WEEK = 7 * 24 * 3600 * 1000;

/** "0.10.2" > "0.9.9" */
export function newer(a: string, b: string): boolean {
  const n = (v: string) => v.replace(/^v/, "").split(/[.-]/).slice(0, 3).map((x) => Number.parseInt(x, 10) || 0);
  const [x, y] = [n(a), n(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/** Yeni sürüm varsa adını döner, yoksa null. Erişilemezse hata fırlatır. */
export async function latestRelease(current: string): Promise<string | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(LATEST, { signal: ctrl.signal, headers: { Accept: "application/vnd.github+json" }, credentials: "omit", referrerPolicy: "no-referrer" });
    if (r.status === 404) throw L("Sürüm bilgisi alınamadı (depo herkese açık olmayabilir).", "Could not read the release (the repository may not be public).");
    if (!r.ok) throw L(`GitHub yanıtı: ${r.status}`, `GitHub replied: ${r.status}`);
    const tag = String(((await r.json()) as { tag_name?: unknown }).tag_name ?? "");
    return tag && newer(tag, current) ? tag.replace(/^v/, "") : null;
  } catch (e) {
    if (typeof e === "string") throw e;
    throw L("GitHub'a ulaşılamadı. İnternetsiz ağda bu normaldir.", "Could not reach GitHub. This is normal on an offline network.");
  } finally {
    clearTimeout(timer);
  }
}
