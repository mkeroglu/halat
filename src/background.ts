// Arka plan işleri: arayüz hatalarını günlüğe yazma, son sekmeleri saklama, haftalık sürüm denetimi.
import { api } from "./api";
import { toast } from "./dom";
import { L } from "./i18n";
import type { Prefs, SavedNode } from "./prefs";
import { latestRelease, WEEK } from "./update";

/** Beklenmeyen arayüz hataları tanı günlüğüne yazılır (yalnızca yerel dosya). */
export function logUiErrors() {
  const send = (m: string) => void api.diagLog("error", m.slice(0, 1500)).catch(() => {});
  window.addEventListener("error", (e) => send(`${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener("unhandledrejection", (e) => {
    const r = e.reason as { stack?: string } | undefined;
    send(String(r?.stack ?? e.reason));
  });
}

/** Sekme düzeni değişince kısa bir gecikmeyle kasaya yazar. */
export class SessionSaver {
  private timer = 0;
  constructor(private save: (tabs: SavedNode[]) => Promise<void>) {}

  changed(prefs: Prefs, snapshot: SavedNode[]) {
    clearTimeout(this.timer);
    if (!prefs.restoreSession) return;
    if (JSON.stringify(snapshot) === JSON.stringify(prefs.lastSession)) return;
    this.timer = window.setTimeout(() => void this.save(snapshot).catch(() => {}), 1500);
  }

  cancel() {
    clearTimeout(this.timer);
  }
}

/** Haftada bir (açıksa) yeni sürüm sorar. Hata sessizce yok sayılır: ağsız ortamlar normaldir. */
export async function weeklyUpdateCheck(prefs: Prefs, version: string, mark: (now: number) => Promise<void>) {
  if (!prefs.updateCheck || Date.now() - prefs.lastUpdateCheck < WEEK) return;
  try {
    const latest = await latestRelease(version);
    await mark(Date.now());
    if (latest) toast(L(`Halat ${latest} yayınlandı. Ayarlar > Hakkında.`, `Halat ${latest} is available. Settings > About.`));
  } catch {
    // Bir sonraki açılışta yeniden denenir.
  }
}
