// Kasa kilit ekranı: ilk açılışta kasa oluşturma, sonra kilit açma.
import { api } from "./api";
import { busy, field, h, logo, segments } from "./dom";
import { L, lang, saveLang, type Lang } from "./i18n";
import { dragRegion, windowControls } from "./titlebar";

export interface LockOptions {
  /** Açık oturum varken sayfa yenilenemez, dil seçimi gösterilmez. */
  canChangeLanguage: boolean;
  enter(): Promise<void>;
}

export async function renderLock(lockScreen: HTMLElement, o: LockOptions) {
  const { exists } = await api.vaultStatus();
  const error = h("p", { class: "form-error", role: "alert" });
  const pw = h("input", { type: "password", autocomplete: "off", required: true });
  const again = h("input", { type: "password", autocomplete: "off", required: !exists });
  const go = h("button", { class: "btn primary block", type: "submit" },
    exists ? L("Kilidi aç", "Unlock") : L("Kasayı oluştur", "Create vault"));
  // İlk açılışta dil seçilebilir; açık oturum varken yenileme panelleri siler.
  const language = o.canChangeLanguage &&
    h("div", { class: "lock-lang" }, segments<Lang>("Language", [["tr", "Türkçe"], ["en", "English"]], lang, (v) => {
      saveLang(v);
      location.reload();
    }));
  lockScreen.replaceChildren(
    h(
      "form",
      {
        class: "lock-card",
        onsubmit: (e: Event) => {
          e.preventDefault();
          void busy(
            go,
            async () => {
              if (!exists && pw.value !== again.value) throw L("Parolalar aynı değil", "The passwords do not match");
              await (exists ? api.vaultUnlock(pw.value) : api.vaultCreate(pw.value));
              pw.value = again.value = "";
              await o.enter();
            },
            (m) => {
              error.textContent = m;
              pw.select();
            },
          );
        },
      },
      logo(72),
      h("h1", {}, exists ? L("Tekrar hoş geldin", "Welcome back") : L("Kasanı oluştur", "Create your vault")),
      h(
        "p",
        { class: "muted" },
        exists
          ? L("Sunucularını görmek için ana parolanı gir.", "Enter your master password to see your hosts.")
          : L("Sunucu listen bu parolayla şifrelenir. Parolayı unutursan kurtarma yolu yok.", "This password encrypts your host list. It cannot be recovered if you forget it."),
      ),
      field(L("Ana parola", "Master password"), pw, exists ? undefined : L("En az 10 karakter", "At least 10 characters")),
      !exists && field(L("Ana parola (tekrar)", "Master password (again)"), again),
      error,
      go,
      language,
    ),
  );
  lockScreen.prepend(dragRegion(h("div", { class: "lock-bar" }, windowControls())));
  // Pencere eklendikten sonra odaklansın.
  requestAnimationFrame(() => pw.focus());
}

