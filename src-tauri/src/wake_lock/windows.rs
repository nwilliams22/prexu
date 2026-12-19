// Both calls run on the dedicated playback-wake thread. Windows releases its
// execution requirement automatically if that thread/process terminates.
#[link(name = "kernel32")]
extern "system" {
    fn SetThreadExecutionState(flags: u32) -> u32;
}
const CONTINUOUS: u32 = 0x80000000;
pub struct Guard;
impl Guard {
    pub fn acquire() -> Result<Self, String> {
        if unsafe { SetThreadExecutionState(CONTINUOUS | 0x1 | 0x2) } == 0 {
            Err(std::io::Error::last_os_error().to_string())
        } else {
            Ok(Self)
        }
    }
}
impl Drop for Guard {
    fn drop(&mut self) {
        if unsafe { SetThreadExecutionState(CONTINUOUS) } == 0 {
            log::warn!("[player:wake] failed to clear Windows execution state");
        }
    }
}
