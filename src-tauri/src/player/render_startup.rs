//! Start a render worker without exposing an uninitialized video output.
use std::sync::mpsc::{self, Sender};
use std::thread::{self, JoinHandle};

/// The worker reports readiness only after creating its render context. Errors
/// before that point are returned to the caller; a panic/disconnect also fails
/// initialization. On failure join the worker so its resources are released.
pub(super) fn spawn_ready(
    name: &str,
    run: impl FnOnce(Sender<Result<(), String>>) + Send + 'static,
) -> Result<JoinHandle<()>, String> {
    let (tx, rx) = mpsc::channel();
    let handle = thread::Builder::new()
        .name(name.into())
        .spawn(move || run(tx))
        .map_err(|e| format!("Spawn render thread: {e}"))?;
    let result = rx
        .recv()
        .unwrap_or_else(|_| Err("Render thread exited before initialization".into()));
    match result {
        Ok(()) => Ok(handle),
        Err(error) => {
            let _ = handle.join();
            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn caller_waits_for_context_but_not_render_loop_exit() {
        let (initializing, begun) = mpsc::channel();
        let (allow_ready, ready) = mpsc::channel();
        let (stop, stopped) = mpsc::channel();
        let (returned, result) = mpsc::channel();
        let caller = thread::spawn(move || {
            let handle = spawn_ready("delayed-renderer", move |tx| {
                initializing.send(()).unwrap();
                ready.recv().unwrap();
                tx.send(Ok(())).unwrap();
                stopped.recv().unwrap();
            })
            .unwrap();
            returned.send(()).unwrap();
            handle.join().unwrap();
        });
        begun.recv().unwrap();
        assert!(matches!(
            result.recv_timeout(Duration::from_millis(50)),
            Err(mpsc::RecvTimeoutError::Timeout)
        ));
        allow_ready.send(()).unwrap();
        result.recv_timeout(Duration::from_secs(5)).unwrap();
        stop.send(()).unwrap();
        caller.join().unwrap();
    }

    #[test]
    fn initialization_error_is_returned_after_resources_drop() {
        let (dropped, released) = mpsc::channel();
        struct Resource(Sender<()>);
        impl Drop for Resource {
            fn drop(&mut self) {
                let _ = self.0.send(());
            }
        }
        let error = spawn_ready("failed-renderer", move |tx| {
            let _resource = Resource(dropped);
            tx.send(Err("EGL initialization failed".into())).unwrap();
        })
        .unwrap_err();
        assert_eq!(error, "EGL initialization failed");
        released.try_recv().unwrap();
    }

    #[test]
    fn worker_exit_without_readiness_is_an_error() {
        assert!(spawn_ready("exited-renderer", |_| {})
            .unwrap_err()
            .contains("before initialization"));
    }

    #[test]
    fn worker_panic_before_readiness_is_an_error() {
        assert!(
            spawn_ready("panicked-renderer", |_| panic!("driver failure"))
                .unwrap_err()
                .contains("before initialization")
        );
    }
}
