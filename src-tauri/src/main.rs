// WeVocalSynth のネイティブ版の入口（リリースではコンソールの窓を出さない）
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    wevocalsynth_lib::run();
}
