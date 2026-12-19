//! One process-wide, thread-affine idle inhibitor. No per-frame IPC or timer.
//! OS ownership (D-Bus connection / thread / process assertion) also releases
//! the request if the app crashes. Layout and Watch Together share the engines.
use std::sync::{mpsc, OnceLock};
use std::time::Duration;

#[cfg(target_os = "linux")]
#[path = "wake_lock/linux.rs"]
mod platform;
#[cfg(target_os = "windows")]
#[path = "wake_lock/windows.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "wake_lock/macos.rs"]
mod platform;
#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
mod platform {
    pub struct Guard;
    impl Guard {
        pub fn acquire() -> Result<Self, String> {
            Err("unsupported platform".into())
        }
    }
}

enum Message {
    Playback(usize, bool),
    Exit(mpsc::Sender<()>),
}
static WORKER: OnceLock<Result<mpsc::Sender<Message>, String>> = OnceLock::new();

/// Deduplicates state from both engines, including an overlapping fallback.
struct Inhibitor<G> {
    playing: [bool; 2],
    guard: Option<G>,
}
impl<G> Default for Inhibitor<G> {
    fn default() -> Self {
        Self {
            playing: [false; 2],
            guard: None,
        }
    }
}
impl<G> Inhibitor<G> {
    fn update(&mut self, source: usize, active: bool, acquire: impl FnOnce() -> Result<G, String>) {
        let was_active = self.playing.iter().any(|v| *v);
        self.playing[source] = active;
        let active = self.playing.iter().any(|v| *v);
        if active == was_active {
            return;
        }
        if active {
            match acquire() {
                Ok(guard) => {
                    self.guard = Some(guard);
                    log::info!("[player:wake] acquired idle/display and system inhibition");
                }
                // Missing desktop service is normal on headless/minimal systems.
                // Retry on the next playback edge, never spam on time updates.
                Err(e) => log::debug!("[player:wake] inhibition unavailable: {e}"),
            }
        } else if self.guard.take().is_some() {
            log::info!("[player:wake] released inhibition");
        }
    }
}
impl<G> Drop for Inhibitor<G> {
    fn drop(&mut self) {
        if self.guard.take().is_some() {
            log::info!("[player:wake] released inhibition on shutdown");
        }
    }
}

fn set(source: usize, active: bool) -> Result<(), String> {
    WORKER
        .get_or_init(|| {
            let (tx, rx) = mpsc::channel();
            std::thread::Builder::new()
                .name("playback-wake".into())
                .spawn(move || {
                    let mut inhibitor = Inhibitor::default();
                    while let Ok(message) = rx.recv() {
                        match message {
                            Message::Playback(source, active) => {
                                inhibitor.update(source, active, platform::Guard::acquire)
                            }
                            Message::Exit(done) => {
                                drop(inhibitor);
                                let _ = done.send(());
                                return;
                            }
                        }
                    }
                })
                .map_err(|e| e.to_string())?;
            Ok(tx)
        })
        .as_ref()
        .map_err(Clone::clone)?
        .send(Message::Playback(source, active))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn playback_set_awake(active: bool) -> Result<(), String> {
    set(1, active)
}

pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("playback-wake")
        .on_event(|_, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                if let Some(Ok(tx)) = WORKER.get() {
                    let (done, wait) = mpsc::channel();
                    let _ = tx.send(Message::Exit(done));
                    // Linux calls have bounded timeouts. Process exit remains a
                    // final cleanup even when a desktop service is unresponsive.
                    let _ = wait.recv_timeout(Duration::from_secs(3));
                }
            }
        })
        .build()
}

/// Lives with the mpv event pump, so cancellation/error/unwind releases too.
#[derive(Default)]
pub(crate) struct NativePlayback {
    started: bool,
    active: bool,
}
impl NativePlayback {
    pub fn restart(&mut self, paused: bool, eof: bool) {
        self.started = true;
        self.transport(paused, eof);
    }
    pub fn transport(&mut self, paused: bool, eof: bool) {
        self.publish(self.started && !paused && !eof);
    }
    pub fn stop(&mut self) {
        self.started = false;
        self.publish(false);
    }
    fn publish(&mut self, active: bool) {
        if active != self.active {
            self.active = active;
            if let Err(e) = set(0, active) {
                log::debug!("[player:wake] worker unavailable: {e}");
            }
        }
    }
}
impl Drop for NativePlayback {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::rc::Rc;
    struct Guard(Rc<Cell<usize>>);
    impl Drop for Guard {
        fn drop(&mut self) {
            self.0.set(self.0.get() - 1);
        }
    }
    #[test]
    fn playback_pause_seek_fallback_stop_and_exit_have_one_owner() {
        let count = Rc::new(Cell::new(0));
        let acquires = Cell::new(0);
        let acquire = || {
            count.set(count.get() + 1);
            acquires.set(acquires.get() + 1);
            Ok(Guard(count.clone()))
        };
        let mut state = Inhibitor::default();
        state.update(0, false, acquire);
        assert_eq!(count.get(), 0);
        for _ in 0..10 {
            state.update(0, true, acquire);
        }
        assert_eq!((count.get(), acquires.get()), (1, 1));
        state.update(1, true, acquire); // fallback overlap
        state.update(0, false, acquire);
        assert_eq!(count.get(), 1);
        state.update(1, false, acquire); // pause/end/error/close
        assert_eq!(count.get(), 0);
        state.update(0, true, acquire); // next episode/resume
        assert_eq!((count.get(), acquires.get()), (1, 2));
        drop(state);
        assert_eq!(count.get(), 0);
    }
    #[test]
    fn missing_service_retries_only_on_next_play_edge() {
        let mut state = Inhibitor::<()>::default();
        let calls = Cell::new(0);
        let fail = || {
            calls.set(calls.get() + 1);
            Err("missing".into())
        };
        state.update(0, true, fail);
        state.update(0, true, fail);
        assert_eq!(calls.get(), 1);
        state.update(0, false, fail);
        state.update(0, true, fail);
        assert_eq!(calls.get(), 2);
        assert!(state.guard.is_none());
    }
}
