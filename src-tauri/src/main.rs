// Windows'ta uygulamanın arkasında konsol penceresi açılmasın.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    halat_lib::run()
}
