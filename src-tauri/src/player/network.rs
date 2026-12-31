//! How native playback rides out a slow, silent or restarting server.
use libmpv2::{MpvInitializer, Result};

/// Seconds of media kept ahead of the playhead.
const CACHE_SECS: i64 = 30;
/// Seconds without data before a connection counts as dead. Must stay well
/// under `CACHE_SECS` so a reconnect finishes before the cache runs out;
/// mpv's default of 60 guarantees a freeze.
const NETWORK_TIMEOUT_SECS: i64 = 15;
/// Longest pause between FFmpeg's reconnect attempts (0, 1, 3, 7, 15, 31 s).
/// When it gives up mpv reports end-of-file, which looks like the end of the
/// episode, so allow longer than mpv's default of 7 (about 11 s in total).
const RECONNECT_OPTIONS: &str = "reconnect_delay_max=31";

const _: () = assert!(NETWORK_TIMEOUT_SECS * 2 <= CACHE_SECS);

pub(crate) fn configure(init: &MpvInitializer) -> Result<()> {
    init.set_property("cache", "yes")?;
    // Plex direct play streams over HTTP: read-ahead costs RAM, not CPU.
    init.set_property("demuxer-readahead-secs", 20_i64)?;
    init.set_property("cache-secs", CACHE_SECS)?;
    // Pause only once the cache is empty. With "no" the picture still freezes,
    // but `paused-for-cache` never turns true and no spinner is shown.
    init.set_property("cache-pause", "yes")?;
    init.set_property("network-timeout", NETWORK_TIMEOUT_SECS)?;
    init.set_property("stream-lavf-o", RECONNECT_OPTIONS)
}
