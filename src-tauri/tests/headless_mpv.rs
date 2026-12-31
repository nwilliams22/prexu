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
//!   #[cfg(any(target_os = "windows", target_os = "linux", target_os = "macos"))]
//!                          — Windows: uses bundled libmpv-2.dll (API 2.x).
//!                            Linux: requires system libmpv-dev (API 2.x / libmpv.so.2).
//!                            macOS: Homebrew mpv through pkg-config.
//!                            NOTE: Linux CI uses ubuntu-24.04 which ships libmpv 2.x;
//!                            ubuntu-22.04 has only API 1.x (mpv 0.35) and will fail.
//!
//! Running locally:
//!   cd src-tauri
//!   cargo test --test headless_mpv -- --nocapture --ignored
//!
//! The test binary locates libmpv-2.dll via the PATH or the DLL already
//! copied to target\debug\deps\ at build time (see CI job for details).

#[cfg(any(target_os = "windows", target_os = "linux", target_os = "macos"))]
#[path = "../src/player/loadfile.rs"]
mod loadfile;

#[cfg(any(target_os = "windows", target_os = "linux", target_os = "macos"))]
#[path = "../src/player/network.rs"]
mod network;

#[cfg(any(target_os = "windows", target_os = "linux", target_os = "macos"))]
mod inner {
    use libmpv2::{
        events::{Event, EventContext, PropertyData},
        mpv_node::MpvNode,
        Format, Mpv,
    };
    use std::io::{BufRead, BufReader, Write};
    use std::net::{TcpListener, TcpStream};
    use std::time::{Duration, Instant};

    // reply_userdata IDs — mirror events.rs conventions
    const REPLY_DURATION: u64 = 1;
    const REPLY_EOF_REACHED: u64 = 2;
    const REPLY_BUFFERING: u64 = 3;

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

    enum Outage {
        /// Connections go silent but stay open; new ones work.
        Silent,
        /// Everything closes after 2 s and new connections are refused.
        Gone,
    }

    /// Serves a 60 s WAV. Connections from the opening moments (mpv seeks while
    /// probing) stop after 5 s of audio; then the outage begins.
    fn failing_server(outage: Outage) -> String {
        const RATE: usize = 176_400; // 44.1 kHz, 16-bit stereo
        let data_len = RATE * 60;
        let mut wav = Vec::with_capacity(44 + data_len);
        wav.extend(b"RIFF");
        wav.extend((36 + data_len as u32).to_le_bytes());
        wav.extend(b"WAVEfmt ");
        wav.extend(16_u32.to_le_bytes());
        wav.extend(1_u16.to_le_bytes());
        wav.extend(2_u16.to_le_bytes());
        wav.extend(44_100_u32.to_le_bytes());
        wav.extend((RATE as u32).to_le_bytes());
        wav.extend(4_u16.to_le_bytes());
        wav.extend(16_u16.to_le_bytes());
        wav.extend(b"data");
        wav.extend((data_len as u32).to_le_bytes());
        wav.resize(44 + data_len, 0);

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/stall.wav", listener.local_addr().unwrap());
        let port = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let mut stalled = Vec::new();
            let mut first_request = None;
            for mut socket in listener.incoming().flatten() {
                if matches!(outage, Outage::Gone)
                    && first_request.is_some_and(|t: Instant| t.elapsed() > Duration::from_secs(2))
                {
                    return; // drops the listener and every held connection
                }
                let total = wav.len();
                let (mut offset, mut end) = (0, total);
                for line in BufReader::new(&socket).lines().map_while(Result::ok) {
                    if line.is_empty() {
                        break;
                    }
                    if let Some(range) = line.to_ascii_lowercase().strip_prefix("range: bytes=") {
                        // Newer FFmpeg names the last byte too: `bytes=44-999`.
                        let (from, to) = range.trim().split_once('-').unwrap();
                        offset = from.parse().unwrap();
                        end = to.parse().map_or(total, |last: usize| total.min(last + 1));
                    }
                }
                eprintln!("[failing_server] request for {offset}..{end}");
                let _ = write!(
                    socket,
                    "HTTP/1.1 206 Partial Content\r\nAccept-Ranges: bytes\r\n\
                     Content-Length: {}\r\nContent-Range: bytes {offset}-{}/{total}\r\n\
                     Connection: close\r\n\r\n",
                    end - offset,
                    end - 1
                );
                let opened = *first_request.get_or_insert_with(|| {
                    if matches!(outage, Outage::Gone) {
                        std::thread::spawn(move || {
                            std::thread::sleep(Duration::from_millis(2_100));
                            let _ = TcpStream::connect(port); // wakes accept()
                        });
                    }
                    Instant::now()
                });
                if opened.elapsed() < Duration::from_secs(5) {
                    let _ = socket.write_all(&wav[offset.min(RATE * 5)..end.min(RATE * 5)]);
                    stalled.push(socket); // keep it open and silent
                } else {
                    let body = wav[offset..end].to_vec();
                    std::thread::spawn(move || socket.write_all(&body));
                }
            }
        });
        url
    }

    /// A connection that goes silent must be reported as buffering, then
    /// recover by itself, and never look like the end of the file.
    #[test]
    #[ignore]
    fn silent_connection_reports_buffering_then_resumes() {
        let mpv = Mpv::with_initializer(|init| {
            init.set_property("vo", "null")?;
            init.set_property("ao", "null")?;
            init.set_property("keep-open", "always")?;
            crate::network::configure(&init)
        })
        .expect("mpv rejected the network settings");
        let mut events = EventContext::new(mpv.ctx);
        events
            .observe_property("paused-for-cache", Format::Flag, REPLY_BUFFERING)
            .unwrap();
        events
            .observe_property("eof-reached", Format::Flag, REPLY_EOF_REACHED)
            .unwrap();
        crate::loadfile::loadfile(&mpv, &failing_server(Outage::Silent), 0).unwrap();

        // Under mpv's default 60 s timeout, so that value fails here too.
        let deadline = Instant::now() + Duration::from_secs(40);
        let mut stalled_at = None;
        let mut resumed = false;
        while !resumed && Instant::now() < deadline {
            if let Some(Ok(Event::PropertyChange {
                reply_userdata,
                change: PropertyData::Flag(on),
                ..
            })) = events.wait_event(0.5)
            {
                match (reply_userdata, on) {
                    (REPLY_BUFFERING, true) => {
                        stalled_at = Some(mpv.get_property::<f64>("time-pos").unwrap());
                    }
                    (REPLY_BUFFERING, false) => resumed = stalled_at.is_some(),
                    (REPLY_EOF_REACHED, true) => panic!("stall reported as end of file"),
                    _ => {}
                }
            }
        }
        let stalled_at = stalled_at.expect("an empty cache was never reported as buffering");
        assert!(resumed, "playback did not reconnect in time");
        std::thread::sleep(Duration::from_secs(1));
        let now = mpv.get_property::<f64>("time-pos").unwrap();
        assert!(now > stalled_at + 0.3, "still frozen: {stalled_at} -> {now}");
    }

    /// When the server never comes back mpv reports end-of-file, exactly as it
    /// does for a real ending. Production must tell the two apart.
    #[test]
    #[ignore]
    fn unreachable_server_is_not_mistaken_for_the_end() {
        let mpv = Mpv::with_initializer(|init| {
            init.set_property("vo", "null")?;
            init.set_property("ao", "null")?;
            init.set_property("keep-open", "always")?;
            crate::network::configure(&init)?;
            // Give up after about a second instead of a minute.
            init.set_property("stream-lavf-o", "reconnect_delay_max=1")
        })
        .unwrap();
        let mut events = EventContext::new(mpv.ctx);
        events
            .observe_property("eof-reached", Format::Flag, REPLY_EOF_REACHED)
            .unwrap();
        crate::loadfile::loadfile(&mpv, &failing_server(Outage::Gone), 0).unwrap();

        // Windows takes the full network timeout to notice each refused
        // connection, so two attempts need over 30 s there.
        let deadline = Instant::now() + Duration::from_secs(90);
        while Instant::now() < deadline {
            if let Some(Ok(Event::PropertyChange {
                reply_userdata: REPLY_EOF_REACHED,
                change: PropertyData::Flag(true),
                ..
            })) = events.wait_event(0.5)
            {
                // `false`: with several players alive FFmpeg's messages reach
                // only one of them, so the file position alone must do.
                assert!(crate::network::ended_by_lost_connection(&mpv, false));
                return;
            }
        }
        panic!("mpv never gave up");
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

// Platforms without a native player have no libmpv to test against.
#[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
#[test]
#[ignore]
fn signal_chain_init_fileloaded_duration_eof() {
    eprintln!(
        "[headless_mpv] skipped on this platform. Test requires: \
         Windows (bundled libmpv-2.dll), or Linux/macOS with libmpv API 2.x. \
         Run with: cd src-tauri && cargo test --test headless_mpv -- --nocapture --ignored"
    );
}
