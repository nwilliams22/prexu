//! How native playback rides out a slow, silent or restarting server.
use libmpv2::{Mpv, MpvInitializer, Result};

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
    // Newer mpv (our Windows build) opens HTTP with libcurl, which ignores both
    // `network-timeout` and `stream-lavf-o`: a silent connection then hangs
    // forever. Use FFmpeg everywhere. Older mpv has no such option, hence the
    // ignored error; `silent_connection_reports_buffering_then_resumes` guards it.
    let _ = init.set_property("curl-enabled", "no");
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

/// Real endings land within a second or two of the reported duration.
const EARLY_END_SECS: f64 = 5.0;

/// A real ending has read practically the whole file; an index at the very end
/// may be left unread.
const FULLY_READ_RATIO: f64 = 0.95;

/// FFmpeg logs this each time it loses a connection and tries again. Newer
/// versions say "retry" when the connection was a reusable one.
pub(crate) fn is_reconnect_log(prefix: &str, text: &str) -> bool {
    prefix.starts_with("ffmpeg")
        && (text.contains("Will reconnect at") || text.contains("Will retry at"))
}

/// Tells a lost connection from the end of the file: mpv raises `eof-reached`
/// for both. An early stop alone is not enough, since a file can report a wrong
/// duration. Direct play is judged by how much of the file was read; transcodes
/// have no useful file size, so for them a logged reconnect decides.
pub(crate) fn ended_by_lost_connection(mpv: &Mpv, reconnected: bool) -> bool {
    let number = |name| mpv.get_property::<f64>(name).unwrap_or(0.0);
    is_lost_connection(
        number("duration") - number("time-pos"),
        number("stream-pos"),
        number("file-size"),
        reconnected,
    )
}

fn is_lost_connection(secs_left: f64, read: f64, size: f64, reconnected: bool) -> bool {
    let unread = read > 0.0 && read < size * FULLY_READ_RATIO;
    secs_left > EARLY_END_SECS && (unread || reconnected)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_early_end_with_unread_data_is_a_lost_connection() {
        assert!(is_lost_connection(765.0, 14e6, 100e6, false));
        // Transcode: only the playlist's size is known.
        assert!(is_lost_connection(765.0, 2e3, 2e3, true));
        assert!(is_lost_connection(765.0, 0.0, 0.0, true));
    }

    #[test]
    fn real_endings_are_not_a_lost_connection() {
        assert!(!is_lost_connection(0.7, 99.9e6, 100e6, true));
        // Wrong duration, but the whole file was read.
        assert!(!is_lost_connection(300.0, 99.9e6, 100e6, false));
        // Unknown duration, or nothing known about the stream.
        assert!(!is_lost_connection(-600.0, 14e6, 100e6, true));
        assert!(!is_lost_connection(300.0, 0.0, 0.0, false));
    }

    #[test]
    fn reconnect_log_ignores_other_warnings() {
        let text =
            "https: Will reconnect at 349668334 in 0 second(s), error=Operation timed out.\n";
        assert!(is_reconnect_log("ffmpeg", text));
        assert!(is_reconnect_log(
            "ffmpeg",
            &text.replace("reconnect", "retry")
        ));
        assert!(!is_reconnect_log(
            "cplayer",
            "Audio device underrun detected.\n"
        ));
        assert!(!is_reconnect_log("ffmpeg", "tls: IO Error: -9806\n"));
    }
}
