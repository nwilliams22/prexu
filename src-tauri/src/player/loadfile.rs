//! Keep per-file resume options compatible with system and bundled mpv.
use libmpv2::{mpv_node::MpvNode, Mpv, Result};

/// mpv 0.38 added an insertion index before the per-file options. Inspect
/// command metadata instead of guessing from the client API or version string.
fn has_insertion_index(mpv: &Mpv) -> Result<bool> {
    let commands = mpv.get_property::<MpvNode>("command-list")?;
    for command in commands.array().into_iter().flatten() {
        let fields: Vec<_> = command.map().into_iter().flatten().collect();
        if !fields
            .iter()
            .any(|(key, value)| key == "name" && value.str() == Some("loadfile"))
        {
            continue;
        }
        return Ok(fields.into_iter().any(|(key, value)| {
            key == "args"
                && value.array().into_iter().flatten().any(|arg| {
                    arg.map()
                        .into_iter()
                        .flatten()
                        .any(|(key, value)| key == "name" && value.str() == Some("index"))
                })
        }));
    }
    Ok(false)
}

/// `quoted_url` has already been escaped for libmpv2's flat command syntax.
pub(crate) fn loadfile(mpv: &Mpv, quoted_url: &str, start_offset_ms: u64) -> Result<()> {
    let opts = format!("start={}", start_offset_ms as f64 / 1000.0);
    if has_insertion_index(mpv)? {
        mpv.command("loadfile", &[quoted_url, "replace", "-1", &opts])
    } else {
        mpv.command("loadfile", &[quoted_url, "replace", &opts])
    }
}

/// Replace mpv's `http-header-fields` list with `header_str`, a comma-separated
/// list of `Name: Value` entries whose parts contain no comma, CR or LF.
///
/// An empty string must clear the list, not be set: mpv stores `""` as a list
/// holding one empty entry, and FFmpeg then ends every HTTP request with an
/// extra CRLF. The server reads that stray CRLF as the start of the next request
/// on a kept-alive connection and answers `400 Bad Request`. A Plex HLS
/// transcode fetches every segment after the first two on a reused connection,
/// so each one failed once and was refetched on a new connection (prexu-y2mq).
pub(crate) fn set_http_header_fields(mpv: &Mpv, header_str: &str) -> Result<()> {
    if header_str.is_empty() {
        mpv.command("change-list", &["http-header-fields", "clr", "\"\""])
    } else {
        mpv.set_property("http-header-fields", header_str)
    }
}

/// Apply the requested initial state before decode can start. The second write
/// preserves warm-engine handoff behavior; callers that omit the option autoplay.
pub(crate) fn loadfile_with_pause(
    mpv: &Mpv,
    quoted_url: &str,
    start_offset_ms: u64,
    initially_paused: Option<bool>,
) -> Result<()> {
    let paused = initially_paused.unwrap_or(false);
    mpv.set_property("pause", paused)?;
    loadfile(mpv, quoted_url, start_offset_ms)?;
    mpv.set_property("pause", paused)
}
