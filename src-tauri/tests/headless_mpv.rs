//! Headless mpv integration test — validates the signal chain that production
//! code relies on for episode queue advancement (prexu-0cs / prexu-ta9).
//!
//! Signal sequence under test:
//!   mpv init succeeds
//!     → FileLoaded observed
//!       → positive duration property observed
//!         → eof-reached true-edge observed
//!
//! The synthetic source `av://lavfi:testsrc` is used so no fixture file is
//! required. Spike verdict (prexu-fbk.2): lavfi IS available in the bundled
//! libmpv-2.dll — confirmed by running the probe on 2026-05-29 against
//! libmpv2 = "4.1.0" / libmpv-2.dll Windows binary.
//!
//! GATING:
//!   #[ignore]              — keeps test out of `cargo test` default run;
//!                            requires explicit `-- --ignored` to run.
//!   #[cfg(any(target_os = "windows", target_os = "linux"))]
//!                          — Windows: uses bundled libmpv-2.dll (API 2.x).
//!                            Linux: requires system libmpv-dev (API 2.x / libmpv.so.2).
//!                            macOS: not supported (no player module compiles there).
//!                            NOTE: Linux CI uses ubuntu-24.04 which ships libmpv 2.x;
//!                            ubuntu-22.04 has only API 1.x (mpv 0.35) and will fail.
//!
//! Running locally:
//!   cd src-tauri
//!   cargo test --test headless_mpv -- --nocapture --ignored
//!
//! The test binary locates libmpv-2.dll via the PATH or the DLL already
//! copied to target\debug\deps\ at build time (see CI job for details).

#[cfg(any(target_os = "windows", target_os = "linux"))]
#[path = "../src/player/loadfile.rs"]
mod loadfile;

#[cfg(any(target_os = "windows", target_os = "linux"))]
mod inner {
    use libmpv2::{
        events::{Event, EventContext, PropertyData},
        mpv_node::MpvNode,
        Format, Mpv,
    };
    use std::time::{Duration, Instant};

    // reply_userdata IDs — mirror events.rs conventions
    const REPLY_DURATION: u64 = 1;
    const REPLY_EOF_REACHED: u64 = 2;

    /// A 1-second synthetic video from lavfi/testsrc at the smallest practical
    /// resolution.  The 5 fps rate keeps CPU time minimal on CI runners.
    const LAVFI_URL: &str = "av://lavfi:testsrc=duration=1:size=32x24:rate=5";

    /// Maximum wall-clock time the event loop is allowed to run.  If all four
    /// signals arrive the loop exits in ~2 s on real hardware; 20 s gives
    /// ample headroom for slow CI runners without hanging indefinitely.
    const MAX_WALL: Duration = Duration::from_secs(20);
    /// Safety cap on loop iterations so the test cannot spin forever even if
    /// wait_event returns immediately every call.
    const MAX_ITERS: u32 = 2_000;

    /// Create a headless Mpv instance configured to match the headless subset
    /// of the production init (keep-open=always, same EOF semantics).
    fn headless_mpv() -> Mpv {
        Mpv::with_initializer(|init| {
            // No window — headless render
            init.set_property("vo", "null")?;
            // No audio output — headless
            init.set_property("ao", "null")?;
            // No hardware decode — software only for reproducibility
            init.set_property("hwdec", "no")?;
            // No physical window — matches production force-window=no
            init.set_property("force-window", "no")?;
            // No embedded cover art display
            init.set_property("audio-display", "no")?;
            // CRITICAL: keep-open=always matches production. With this set mpv
            // pauses at EOF instead of unloading, and raises eof-reached=true
            // rather than always firing EndFile for natural EOF.
            init.set_property("keep-open", "always")?;
            // Speed up playback so the 1s clip finishes quickly on CI
            init.set_property("speed", 100_i64)?;
            Ok(())
        })
        .expect("headless mpv init failed — is libmpv-2.dll on PATH or in the test binary dir?")
    }

    /// prexu-y2mq: an empty header string must leave no entry behind. mpv
    /// stores `""` as one empty entry, which makes FFmpeg end each request
    /// with an extra CRLF and breaks the next request on a kept-alive
    /// connection (HTTP 400 on every reused HLS segment fetch).
    #[test]
    #[ignore]
    fn empty_header_string_clears_http_header_fields() {
        let mpv = headless_mpv();
        let entries = |mpv: &Mpv| -> Vec<String> {
            let node = mpv.get_property::<MpvNode>("http-header-fields").unwrap();
            node.array()
                .into_iter()
                .flatten()
                .map(|entry| entry.str().unwrap_or_default().to_owned())
                .collect()
        };
        crate::loadfile::set_http_header_fields(&mpv, "A: 1,B: 2").unwrap();
        assert_eq!(entries(&mpv), ["A: 1", "B: 2"]);
        crate::loadfile::set_http_header_fields(&mpv, "").unwrap();
        assert!(
            entries(&mpv).is_empty(),
            "an empty entry adds a CRLF to every request"
        );
    }

    #[test]
    #[ignore]
    fn paused_load_prepares_without_advancing_then_explicit_play_and_solo_autoplay() {
        let mpv = headless_mpv();
        mpv.set_property("speed", 1.0_f64).unwrap();
        let mut events = EventContext::new(mpv.ctx);
        let source = "av://lavfi:testsrc=duration=10:size=32x24:rate=25";
        for paused in [Some(true), None] {
            crate::loadfile::loadfile_with_pause(&mpv, source, 800, paused).unwrap();
            let deadline = Instant::now() + MAX_WALL;
            let mut prepared = false;
            while Instant::now() < deadline {
                if matches!(events.wait_event(0.1), Some(Ok(Event::PlaybackRestart))) {
                    prepared = true;
                    break;
                }
            }
            assert!(prepared, "decoder readiness must arrive even while paused");
            let start = mpv.get_property::<f64>("time-pos").unwrap();
            std::thread::sleep(Duration::from_millis(400));
            let end = mpv.get_property::<f64>("time-pos").unwrap();
            assert_eq!(mpv.get_property::<bool>("pause").unwrap(), paused.unwrap_or(false));
            if paused == Some(true) {
                assert!((start - 0.8).abs() < 0.15, "resume position: {start}");
                assert!((end - start).abs() < 0.01, "paused media advanced: {start} -> {end}");
                mpv.set_property("pause", false).unwrap();
                std::thread::sleep(Duration::from_millis(400));
                assert!(mpv.get_property::<f64>("time-pos").unwrap() > end + 0.15);
                // The next solo load must clear an inherited pause.
                mpv.set_property("pause", true).unwrap();
            } else {
                assert!(end > start + 0.15, "solo autoplay did not advance");
            }
        }
    }

    #[test]
    #[ignore]
    fn production_loadfile_preserves_resume_and_resets_next_file() {
        let mpv = headless_mpv();
        mpv.set_property("pause", true).unwrap();
        let mut events = EventContext::new(mpv.ctx);
        // A second load at zero must not inherit the preceding resume offset.
        for offset_ms in [800, 0] {
            crate::loadfile::loadfile(
                &mpv,
                "av://lavfi:testsrc=duration=2:size=32x24:rate=25",
                offset_ms,
            )
            .expect("production loadfile rejected by runtime");
            let deadline = Instant::now() + MAX_WALL;
            let mut restarted = false;
            while Instant::now() < deadline {
                if matches!(events.wait_event(0.1), Some(Ok(Event::PlaybackRestart))) {
                    restarted = true;
                    break;
                }
            }
            assert!(restarted, "no playback restart for offset {offset_ms}");
            let position = mpv.get_property::<f64>("time-pos").unwrap();
            assert!(
                (position - offset_ms as f64 / 1000.0).abs() < 0.15,
                "offset {offset_ms}: actual position {position}"
            );
        }
    }

    #[test]
    #[ignore]
    fn signal_chain_init_fileloaded_duration_eof() {
        let mpv = headless_mpv();

        let mut ev_ctx = EventContext::new(mpv.ctx);

        ev_ctx
            .observe_property("duration", Format::Double, REPLY_DURATION)
            .expect("observe duration failed");
        ev_ctx
            .observe_property("eof-reached", Format::Flag, REPLY_EOF_REACHED)
            .expect("observe eof-reached failed");

        // Issue loadfile — this is the equivalent of the production
        // player_load_file Tauri command
        crate::loadfile::loadfile(&mpv, LAVFI_URL, 0).expect("loadfile command failed");

        // ── Event loop ───────────────────────────────────────────────────────
        // Poll with a 0.5s wait_event timeout.  The loop exits early as soon as
        // all four signals are observed, or hard-stops at MAX_WALL / MAX_ITERS
        // (whichever comes first) so it can never hang CI.

        let deadline = Instant::now() + MAX_WALL;
        let mut iters: u32 = 0;

        let got_init = true; // satisfied by successful headless_mpv() above
        let mut got_file_loaded = false;
        let mut got_positive_duration = false;
        let mut got_eof = false;

        while iters < MAX_ITERS && Instant::now() < deadline {
            iters += 1;

            match ev_ctx.wait_event(0.5) {
                Some(Ok(Event::FileLoaded)) => {
                    eprintln!("[headless_mpv] FileLoaded (iter {})", iters);
                    got_file_loaded = true;
                }
                Some(Ok(Event::PropertyChange {
                    reply_userdata: REPLY_DURATION,
                    change: PropertyData::Double(d),
                    ..
                })) => {
                    eprintln!("[headless_mpv] duration={:.3} (iter {})", d, iters);
                    if d > 0.0 {
                        got_positive_duration = true;
                    }
                }
                Some(Ok(Event::PropertyChange {
                    reply_userdata: REPLY_EOF_REACHED,
                    change: PropertyData::Flag(reached),
                    ..
                })) => {
                    eprintln!("[headless_mpv] eof-reached={} (iter {})", reached, iters);
                    if reached {
                        got_eof = true;
                        // Rising edge seen — no need to keep looping
                        break;
                    }
                }
                Some(Err(e)) => {
                    // mpv errors are unexpected; record and keep going so the
                    // asserts below emit the clearest possible failure message
                    eprintln!("[headless_mpv] mpv error: {:?} (iter {})", e, iters);
                }
                None => {
                    // wait_event timed out — normal, keep iterating
                }
                Some(Ok(other)) => {
                    eprintln!("[headless_mpv] event: {:?} (iter {})", other, iters);
                }
            }

            // Fast-exit once all four signals collected
            if got_init && got_file_loaded && got_positive_duration && got_eof {
                break;
            }
        }

        // ── Assertions ───────────────────────────────────────────────────────
        // Ordered so the failure message names the earliest missing signal.

        assert!(
            got_init,
            "SIGNAL 1 MISSING: mpv init did not succeed (unreachable — init panics above)"
        );
        assert!(
            got_file_loaded,
            "SIGNAL 2 MISSING: FileLoaded was never observed (lavfi source failed to open?)"
        );
        assert!(
            got_positive_duration,
            "SIGNAL 3 MISSING: positive duration was never observed (demuxer did not parse headers?)"
        );
        assert!(
            got_eof,
            "SIGNAL 4 MISSING: eof-reached true-edge was never observed \
             (keep-open=always requires eof-reached, not EndFile) — \
             ran {} iters / {:.1?} wall time",
            iters, MAX_WALL
        );

        eprintln!(
            "[headless_mpv] PASS — all 4 signals observed in {} iters",
            iters
        );
    }
}

// On non-Windows/Linux platforms the test cannot run (Windows uses bundled libmpv-2.dll,
// Linux requires system libmpv with API 2.x). The skip stub allows `cargo test` on macOS
// to complete without error.
#[cfg(not(any(target_os = "windows", target_os = "linux")))]
#[test]
#[ignore]
fn signal_chain_init_fileloaded_duration_eof() {
    eprintln!(
        "[headless_mpv] skipped on this platform. Test requires: \
         Windows (bundled libmpv-2.dll) or Linux with libmpv-dev (API 2.x / libmpv.so.2). \
         Run with: cd src-tauri && cargo test --test headless_mpv -- --nocapture --ignored"
    );
}
