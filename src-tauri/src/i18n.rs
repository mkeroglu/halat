//! Kullanıcıya gösterilen metinlerin dili. Her metin Türkçe ve İngilizce yan yana yazılır;
//! böylece eksik çeviri anahtarı olamaz.

use std::sync::atomic::{AtomicBool, Ordering};

static ENGLISH: AtomicBool = AtomicBool::new(false);

pub fn set(lang: &str) {
    ENGLISH.store(lang != "tr", Ordering::Relaxed);
}

pub fn english() -> bool {
    ENGLISH.load(Ordering::Relaxed)
}

/// `tr!("Türkçe {x}", "English {x}")` -> String
#[macro_export]
macro_rules! tr {
    ($tr:literal, $en:literal) => {
        if $crate::i18n::english() {
            format!($en)
        } else {
            format!($tr)
        }
    };
}
