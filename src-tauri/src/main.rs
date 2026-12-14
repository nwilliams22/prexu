// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// Cap glibc malloc arenas before any thread starts (prexu-9334).
///
/// glibc gives each contending thread its own arena, up to 8 x cores. With
/// mpv decoder threads and llvmpipe rasterizer threads the main process ended
/// up with ~94 arenas, each keeping its freed pages: RSS grew 247 -> 1583 MB
/// over a 4 h mixed session while the live heap stayed ~80-150 MB (see
/// docs/performance.md). An explicit `MALLOC_ARENA_MAX` / glibc tunable wins.
#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn cap_malloc_arenas() {
    const ARENA_MAX: libc::c_int = 4;
    let tuned = std::env::var_os("MALLOC_ARENA_MAX").is_some()
        || std::env::var("GLIBC_TUNABLES").is_ok_and(|t| t.contains("arena_max"));
    if !tuned {
        // SAFETY: mallopt only adjusts allocator parameters; called once, before
        // any other thread exists.
        unsafe { libc::mallopt(libc::M_ARENA_MAX, ARENA_MAX) };
    }
}

fn main() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    cap_malloc_arenas();
    app_lib::run();
}
