//! Web-process hang watchdog (prexu-eokk, BAD-633).
//!
//! WebKitGTK 2.54 can deadlock the WebKitWebProcess main thread: on a
//! layer/scroll lock inversion while the poster grid is scrolled fast, and in
//! `ThreadedCompositor::releaseMemory` under memory pressure. The UI process
//! stays healthy in its GTK loop, but the window takes no input and never
//! repaints again. This module makes that recoverable.
//!
//! **Detection.** A glib timer in the UI process sends a trivial script to the
//! page with `webkit_web_view_evaluate_javascript` every [`PING_INTERVAL_MS`].
//! The reply needs the WebProcess main thread, which is exactly the thread both
//! deadlocks block, and `kill -STOP` reproduces the same symptom. When a ping
//! has gone unanswered for [`HANG_TIMEOUT_MS`], the page is hung.
//!
//! Why 10 s: WebKit's own responsiveness timer flags a page after 3 s, and
//! the longest main-thread tasks Prexu runs (a large library JSON parse, a GC
//! pass) take a few seconds at most. 10 s is over 3× that, so a slow but live
//! page never trips it. It is also short enough that the window recovers
//! before most people would force-quit it.
//!
//! **Recovery: automatic, to Home.** A "Reload" button cannot render inside a
//! webview whose web process is hung, and a native dialog would need a second
//! UI stack. So the watchdog terminates the web process
//! (`webkit_web_view_terminate_web_process`; a stopped or deadlocked process
//! cannot answer a normal reload) and loads the app root. That restarts the SPA
//! on Home. It does not go back to the route that hung: the second freeze
//! deadlocked on every visit to Movies, so returning there would hang again.
//!
//! **No false positives during legitimate long work:**
//! - Startup and every reload: the watchdog is not armed until the page
//!   answers its first ping. Before that, only [`UNARMED_HANG_TIMEOUT_MS`]
//!   (60 s with no answer at all) counts as a hang.
//! - Suspend/resume, or a UI main thread blocked for seconds (GL or mpv
//!   setup): a timer tick that arrives more than [`STALL_GAP_MS`] late means
//!   *we* were not running, so the outstanding ping is discarded rather than
//!   charged to the web process.
//! - Native video playback: the page keeps running JS (controls, timeline
//!   reports), so it keeps answering. Nothing special is needed.
//! - A navigation or a web-process crash disarms the watchdog and invalidates
//!   any in-flight ping (a generation counter), so a reply cancelled by a load
//!   is never mistaken for a hang.
//!
//! A page that hangs on every load must not loop: at most
//! [`MAX_RECOVERIES_PER_WINDOW`] recoveries run per [`RECOVERY_WINDOW_MS`],
//! after which the watchdog waits for the oldest one to age out.
//!
//! Set `PREXU_NO_WEBVIEW_WATCHDOG=1` to disable it.
//!
//! The state machine ([`Watchdog`]) is pure and unit-tested. The GTK wiring
//! is in [`install`] and is Linux-only.

use std::collections::VecDeque;

/// How often the UI process pings the page.
pub const PING_INTERVAL_MS: u64 = 2_000;
/// An armed page with no reply for this long is hung.
pub const HANG_TIMEOUT_MS: u64 = 10_000;
/// Before the first reply after a (re)load, no answer for this long is a hang.
pub const UNARMED_HANG_TIMEOUT_MS: u64 = 60_000;
/// A timer tick later than this after the previous one means the UI process
/// itself was not running (suspend, blocked main thread).
pub const STALL_GAP_MS: u64 = 5_000;
pub const MAX_RECOVERIES_PER_WINDOW: usize = 3;
pub const RECOVERY_WINDOW_MS: u64 = 10 * 60_000;

/// What the GTK side should do after a [`Watchdog::tick`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Nothing,
    /// Send a ping carrying this generation.
    Ping(u64),
    /// The page is hung. Terminate the web process and load Home.
    Recover { silent_ms: u64, armed: bool },
    /// The page is hung, but the recovery budget is used up. Logged once per
    /// hang; retried when the oldest recovery leaves the window.
    Throttled { silent_ms: u64 },
}

/// A notable change, for logging by the caller.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Event {
    None,
    /// First reply since start or reload; hang detection is now armed.
    Armed { after_ms: u64 },
    /// The timer itself was stalled (suspend/resume); outstanding ping dropped.
    Stalled { gap_ms: u64 },
}

#[derive(Debug)]
pub struct Watchdog {
    generation: u64,
    armed: bool,
    load_started_at: u64,
    ping_sent_at: Option<u64>,
    last_tick: Option<u64>,
    recoveries: VecDeque<u64>,
    throttle_logged: bool,
}

impl Watchdog {
    pub fn new(now: u64) -> Self {
        Self {
            generation: 0,
            armed: false,
            load_started_at: now,
            ping_sent_at: None,
            last_tick: None,
            recoveries: VecDeque::new(),
            throttle_logged: false,
        }
    }

    #[cfg(test)]
    fn armed(&self) -> bool {
        self.armed
    }

    /// Called every [`PING_INTERVAL_MS`]. Returns the action plus any event to log.
    pub fn tick(&mut self, now: u64) -> (Action, Event) {
        let mut event = Event::None;
        if let Some(last) = self.last_tick {
            let gap = now.saturating_sub(last);
            if gap > STALL_GAP_MS {
                // We were not running; whatever the page did meanwhile, it was
                // not given a fair chance to answer. Start the ping over.
                self.ping_sent_at = None;
                event = Event::Stalled { gap_ms: gap };
            }
        }
        self.last_tick = Some(now);
        while self
            .recoveries
            .front()
            .is_some_and(|&t| now.saturating_sub(t) >= RECOVERY_WINDOW_MS)
        {
            self.recoveries.pop_front();
        }

        let Some(sent) = self.ping_sent_at else {
            self.ping_sent_at = Some(now);
            return (Action::Ping(self.generation), event);
        };

        let silent_ms = now.saturating_sub(sent);
        let hung = if self.armed {
            silent_ms >= HANG_TIMEOUT_MS
        } else {
            silent_ms >= HANG_TIMEOUT_MS
                && now.saturating_sub(self.load_started_at) >= UNARMED_HANG_TIMEOUT_MS
        };
        if !hung {
            return (Action::Nothing, event);
        }
        if self.recoveries.len() >= MAX_RECOVERIES_PER_WINDOW {
            if self.throttle_logged {
                return (Action::Nothing, event);
            }
            self.throttle_logged = true;
            return (Action::Throttled { silent_ms }, event);
        }
        let armed = self.armed;
        self.throttle_logged = false;
        self.recoveries.push_back(now);
        self.reset_for_load(now);
        (Action::Recover { silent_ms, armed }, event)
    }

    /// A reply arrived for the ping of `generation`.
    pub fn reply(&mut self, generation: u64, now: u64) -> Event {
        if generation != self.generation || self.ping_sent_at.is_none() {
            return Event::None;
        }
        self.ping_sent_at = None;
        self.throttle_logged = false;
        if !self.armed {
            self.armed = true;
            return Event::Armed {
                after_ms: now.saturating_sub(self.load_started_at),
            };
        }
        Event::None
    }

    /// A navigation started, or the web process went away. In-flight pings
    /// are void and detection waits for the new page's first reply.
    pub fn reset_for_load(&mut self, now: u64) {
        self.generation += 1;
        self.armed = false;
        self.load_started_at = now;
        self.ping_sent_at = None;
    }
}

/// The app root (`scheme://authority/`) of the current page, i.e. Home.
/// Path, query and fragment are dropped, so the result is also safe to log.
pub fn app_root(uri: &str) -> Option<String> {
    let (scheme, rest) = uri.split_once("://")?;
    if scheme.is_empty() {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    // Never carry userinfo (user:pass@host) into a URL we load or log.
    let host = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    if host.is_empty() {
        return None;
    }
    Some(format!("{scheme}://{host}/"))
}

#[cfg(target_os = "linux")]
pub fn install<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    if std::env::var_os("PREXU_NO_WEBVIEW_WATCHDOG").is_some() {
        log::warn!("[webview:watchdog] disabled by PREXU_NO_WEBVIEW_WATCHDOG");
        return;
    }
    if let Err(e) = window.with_webview(|pw| linux::start(pw.inner())) {
        log::error!("[webview:watchdog] with_webview failed, watchdog not installed: {e:?}");
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use std::cell::RefCell;
    use std::rc::Rc;
    use std::time::{Duration, Instant};
    use webkit2gtk::{glib, LoadEvent, WebViewExt};

    pub(super) fn start(webview: webkit2gtk::WebView) {
        let epoch = Instant::now();
        let now = move || epoch.elapsed().as_millis() as u64;
        let dog = Rc::new(RefCell::new(Watchdog::new(now())));

        {
            let dog = dog.clone();
            webview.connect_load_changed(move |_, ev| {
                if ev == LoadEvent::Started {
                    log::debug!("[webview:watchdog] load started — disarmed until first reply");
                    dog.borrow_mut().reset_for_load(now());
                }
            });
        }
        {
            let dog = dog.clone();
            webview.connect_web_process_terminated(move |_, reason| {
                log::warn!("[webview:watchdog] web process terminated ({reason:?}) — disarmed");
                dog.borrow_mut().reset_for_load(now());
            });
        }

        log::info!(
            "[webview:watchdog] installed: ping every {PING_INTERVAL_MS} ms, hang after {HANG_TIMEOUT_MS} ms without a reply (armed on first reply)"
        );
        let weak = glib::object::ObjectExt::downgrade(&webview);
        glib::timeout_add_local(Duration::from_millis(PING_INTERVAL_MS), move || {
            let Some(webview) = weak.upgrade() else {
                return glib::ControlFlow::Break;
            };
            let (action, event) = dog.borrow_mut().tick(now());
            if let Event::Stalled { gap_ms } = event {
                log::info!(
                    "[webview:watchdog] timer stalled {gap_ms} ms (suspend/resume or busy UI thread) — ping restarted"
                );
            }
            match action {
                Action::Nothing => {}
                Action::Ping(generation) => {
                    let dog = dog.clone();
                    webview.evaluate_javascript(
                        "0",
                        None,
                        None,
                        None::<&webkit2gtk::gio::Cancellable>,
                        move |_result| {
                            // Any answer (even a JS error) proves the web
                            // process main thread ran; a hung one never answers.
                            if let Event::Armed { after_ms } =
                                dog.borrow_mut().reply(generation, now())
                            {
                                log::info!(
                                    "[webview:watchdog] armed: page answered {after_ms} ms after load"
                                );
                            }
                        },
                    );
                }
                Action::Throttled { silent_ms } => {
                    log::error!(
                        "[webview:watchdog] page still hung ({silent_ms} ms without a reply) but {MAX_RECOVERIES_PER_WINDOW} recoveries already ran in the last {} min — waiting before the next",
                        RECOVERY_WINDOW_MS / 60_000
                    );
                }
                Action::Recover { silent_ms, armed } => recover(&webview, silent_ms, armed),
            }
            glib::ControlFlow::Continue
        });
    }

    fn recover(webview: &webkit2gtk::WebView, silent_ms: u64, armed: bool) {
        let root = webview.uri().and_then(|u| app_root(u.as_str()));
        log::warn!(
            "[webview:watchdog] web process unresponsive for {silent_ms} ms ({}) — terminating it and reloading to Home ({})",
            if armed { "armed" } else { "never answered since load" },
            root.as_deref().unwrap_or("<no uri; plain reload>")
        );
        webview.terminate_web_process();
        match root {
            Some(root) => webview.load_uri(&root),
            None => webview.reload(),
        }
        log::info!("[webview:watchdog] recovery load issued");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Drive ticks every PING_INTERVAL_MS from `from` (exclusive) to `to`
    /// (inclusive), answering every ping when `answer` is true. Returns the
    /// last non-Nothing action seen.
    fn run(d: &mut Watchdog, from: u64, to: u64, answer: bool) -> Vec<(u64, Action)> {
        let mut out = Vec::new();
        let mut t = from + PING_INTERVAL_MS;
        while t <= to {
            let (a, _) = d.tick(t);
            if let Action::Ping(g) = a {
                if answer {
                    d.reply(g, t + 5);
                }
            }
            if !matches!(a, Action::Nothing | Action::Ping(_)) {
                out.push((t, a));
            }
            t += PING_INTERVAL_MS;
        }
        out
    }

    #[test]
    fn responsive_page_never_recovers() {
        let mut d = Watchdog::new(0);
        assert!(run(&mut d, 0, 3_600_000, true).is_empty());
        assert!(d.armed());
    }

    #[test]
    fn armed_hang_recovers_after_timeout() {
        let mut d = Watchdog::new(0);
        run(&mut d, 0, 10_000, true);
        assert!(d.armed());
        // Page stops answering from t=10 000.
        let acts = run(&mut d, 10_000, 40_000, false);
        let (t, a) = acts[0];
        assert!(matches!(a, Action::Recover { armed: true, .. }), "{a:?}");
        // First unanswered ping goes out at 12 000; recover at >= 22 000.
        assert_eq!(t, 12_000 + HANG_TIMEOUT_MS);
        // After recovery it is disarmed and does not recover again quickly.
        assert!(!d.armed());
        assert_eq!(acts.len(), 1);
    }

    #[test]
    fn slow_but_live_page_is_not_hung() {
        let mut d = Watchdog::new(0);
        run(&mut d, 0, 4_000, true);
        // A 9 s main-thread task: the ping sent at 6 000 is answered at 15 000.
        assert!(matches!(d.tick(6_000).0, Action::Ping(_)));
        for t in [8_000, 10_000, 12_000, 14_000] {
            assert_eq!(d.tick(t).0, Action::Nothing);
        }
        d.reply(d.generation, 15_000);
        assert!(run(&mut d, 14_000, 60_000, true).is_empty());
    }

    #[test]
    fn startup_is_not_a_hang_until_unarmed_timeout() {
        let mut d = Watchdog::new(0);
        let acts = run(&mut d, 0, UNARMED_HANG_TIMEOUT_MS - PING_INTERVAL_MS, false);
        assert!(acts.is_empty());
        let acts = run(&mut d, UNARMED_HANG_TIMEOUT_MS - PING_INTERVAL_MS, 70_000, false);
        assert!(matches!(acts[0].1, Action::Recover { armed: false, .. }));
    }

    #[test]
    fn suspend_gap_discards_outstanding_ping() {
        let mut d = Watchdog::new(0);
        run(&mut d, 0, 10_000, true);
        let (a, _) = d.tick(12_000);
        assert!(matches!(a, Action::Ping(_)));
        // Laptop sleeps; the next tick lands 2 h later, before the reply.
        let (a, e) = d.tick(12_000 + 7_200_000);
        assert!(matches!(e, Event::Stalled { .. }));
        assert!(matches!(a, Action::Ping(_)), "fresh ping, not a recovery: {a:?}");
    }

    #[test]
    fn navigation_voids_inflight_ping() {
        let mut d = Watchdog::new(0);
        run(&mut d, 0, 10_000, true);
        let (a, _) = d.tick(12_000);
        let Action::Ping(old) = a else { panic!() };
        d.reset_for_load(12_500);
        // A reply for the cancelled ping does not arm the new page.
        assert_eq!(d.reply(old, 12_600), Event::None);
        assert!(!d.armed());
    }

    #[test]
    fn stale_reply_after_recovery_is_ignored() {
        let mut d = Watchdog::new(0);
        run(&mut d, 0, 10_000, true);
        let old = d.generation;
        let acts = run(&mut d, 10_000, 30_000, false);
        assert!(matches!(acts[0].1, Action::Recover { .. }));
        assert_eq!(d.reply(old, 30_001), Event::None);
        assert!(!d.armed());
    }

    #[test]
    fn recovery_loop_is_throttled_then_resumes() {
        let mut d = Watchdog::new(0);
        run(&mut d, 0, 4_000, true);
        // Never answers again: unarmed recoveries every ~60 s.
        let acts = run(&mut d, 4_000, 400_000, false);
        let recovers = acts
            .iter()
            .filter(|(_, a)| matches!(a, Action::Recover { .. }))
            .count();
        let throttles = acts
            .iter()
            .filter(|(_, a)| matches!(a, Action::Throttled { .. }))
            .count();
        assert_eq!(recovers, MAX_RECOVERIES_PER_WINDOW);
        assert_eq!(throttles, 1, "throttle is logged once: {acts:?}");
        // Once the first recovery is older than the window, recovery resumes.
        let first = acts[0].0;
        let acts = run(&mut d, 400_000, first + RECOVERY_WINDOW_MS + 2 * PING_INTERVAL_MS, false);
        assert!(acts.iter().any(|(_, a)| matches!(a, Action::Recover { .. })));
    }

    #[test]
    fn app_root_strips_route_query_and_credentials() {
        assert_eq!(
            app_root("tauri://localhost/library/2?X-Plex-Token=abc#x").as_deref(),
            Some("tauri://localhost/")
        );
        assert_eq!(
            app_root("http://localhost:1420/movies").as_deref(),
            Some("http://localhost:1420/")
        );
        assert_eq!(
            app_root("http://u:p@localhost:1420/").as_deref(),
            Some("http://localhost:1420/")
        );
        assert_eq!(app_root("tauri://localhost").as_deref(), Some("tauri://localhost/"));
        assert_eq!(app_root("about:blank"), None);
        assert_eq!(app_root("://x"), None);
    }
}
