use std::ffi::{c_char, c_void, CString};
type CFStringRef = *const c_void;
#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFStringCreateWithCString(
        allocator: *const c_void,
        text: *const c_char,
        encoding: u32,
    ) -> CFStringRef;
    fn CFRelease(value: *const c_void);
}
#[link(name = "IOKit", kind = "framework")]
extern "C" {
    fn IOPMAssertionCreateWithName(
        kind: CFStringRef,
        level: u32,
        name: CFStringRef,
        id: *mut u32,
    ) -> i32;
    fn IOPMAssertionRelease(id: u32) -> i32;
}
pub struct Guard(Vec<u32>);
impl Guard {
    pub fn acquire() -> Result<Self, String> {
        let mut guard = Self(Vec::new());
        for kind in ["PreventUserIdleDisplaySleep", "PreventUserIdleSystemSleep"] {
            let kind = CString::new(kind).unwrap();
            let name = CString::new("Prexu video playback").unwrap();
            unsafe {
                let kind = CFStringCreateWithCString(std::ptr::null(), kind.as_ptr(), 0x08000100);
                let name = CFStringCreateWithCString(std::ptr::null(), name.as_ptr(), 0x08000100);
                if kind.is_null() || name.is_null() {
                    if !kind.is_null() {
                        CFRelease(kind);
                    }
                    if !name.is_null() {
                        CFRelease(name);
                    }
                    return Err("could not allocate assertion strings".into());
                }
                let mut id = 0;
                let result = IOPMAssertionCreateWithName(kind, 255, name, &mut id);
                CFRelease(kind);
                CFRelease(name);
                if result != 0 {
                    return Err(format!("IOPMAssertionCreateWithName: {result}"));
                }
                guard.0.push(id);
            }
        }
        Ok(guard)
    }
}
impl Drop for Guard {
    fn drop(&mut self) {
        for id in self.0.drain(..) {
            let result = unsafe { IOPMAssertionRelease(id) };
            if result != 0 {
                log::warn!("[player:wake] IOPMAssertionRelease: {result}");
            }
        }
    }
}
