//! Local hardware hints for the "Auto" visual-effects level (prexu-6blw.1).
//!
//! `get_hardware_hints` answers four questions from local reads only — nothing
//! is sent anywhere:
//!
//! - total physical RAM,
//! - logical CPU cores,
//! - whether graphics acceleration is really in use (software rasterizers
//!   such as llvmpipe, WARP / Microsoft Basic Render Driver count as "no"),
//! - the OS "reduce motion" / "show animations" accessibility setting.
//!
//! Every field is optional: `None` means "could not be read reliably on this
//! platform", never a guess. How each field is read:
//!
//! | field          | Linux                                   | Windows                                   | macOS                                         |
//! |----------------|-----------------------------------------|-------------------------------------------|-----------------------------------------------|
//! | RAM            | `/proc/meminfo` `MemTotal`              | `GlobalMemoryStatusEx`                    | `sysctl hw.memsize`                           |
//! | cores          | `available_parallelism` (all)           |                                           |                                               |
//! | GPU            | GL_RENDERER of a 1x1 EGL pbuffer context on the session's X11/Wayland display (llvmpipe/softpipe/swrast = software) | DXGI adapter 0 (Basic Render Driver / software flag = software) | `MTLCreateSystemDefaultDevice` (none = software) |
//! | reduce motion  | `gtk-enable-animations` (what WebKitGTK uses for `prefers-reduced-motion`) | `SPI_GETCLIENTAREAANIMATION` | `NSWorkspace.accessibilityDisplayShouldReduceMotion` |
//!
//! The GPU probe is the only non-trivial cost (a GL context on Linux, a Metal
//! device on macOS), so it runs once per process on a blocking worker thread —
//! never the UI thread — and is cached. Only the reduce-motion read touches the
//! UI thread. Call the command lazily — it is not on the startup path.

use std::sync::OnceLock;
use std::time::Instant;

use serde::Serialize;
use tauri::AppHandle;

/// Result of `get_hardware_hints`. Serialized camelCase for the TS wrapper
/// (`src/services/hardware-hints.ts`).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HardwareHints {
    /// "linux" | "windows" | "macos" | other `std::env::consts::OS`.
    pub platform: &'static str,
    /// Total physical memory in MiB.
    pub total_memory_mb: Option<u64>,
    /// Logical CPU cores available to this process.
    pub logical_cores: Option<u32>,
    /// `Some(false)` when rendering is in software.
    pub gpu_accelerated: Option<bool>,
    /// Renderer / adapter / device name the GPU verdict was based on.
    pub gpu_renderer: Option<String>,
    /// `Some(true)` when the OS asks apps to reduce motion.
    pub reduce_motion: Option<bool>,
    /// Time the command took, for the < 50 ms budget.
    pub elapsed_ms: f64,
}

/// GPU verdict + the string it was based on. Cached per process.
#[derive(Debug, Clone, PartialEq)]
struct GpuProbe {
    accelerated: Option<bool>,
    renderer: Option<String>,
}

static GPU_PROBE: OnceLock<GpuProbe> = OnceLock::new();

fn cached_gpu_probe() -> GpuProbe {
    GPU_PROBE
        .get_or_init(|| {
            let probe_started = Instant::now();
            let probe = platform::probe_gpu();
            log::debug!(
                "[system:hints] GPU probe (once per process, worker thread) took {:.1} ms",
                probe_started.elapsed().as_secs_f64() * 1000.0
            );
            probe
        })
        .clone()
}

#[tauri::command]
pub async fn get_hardware_hints(app: AppHandle) -> Result<HardwareHints, String> {
    let started = Instant::now();
    log::debug!("[system:hints] get_hardware_hints requested");
    // The GPU probe can cost tens of ms the first time (a GL context on
    // llvmpipe), so it runs on a blocking worker, never the UI thread.
    let gpu_task = tauri::async_runtime::spawn_blocking(cached_gpu_probe);
    // The reduce-motion setting is a GtkSettings / AppKit read: UI thread, cheap.
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(platform::reduce_motion());
    })
    .map_err(|e| format!("run_on_main_thread failed: {e}"))?;
    let reduce_motion = rx
        .await
        .map_err(|_| "reduce-motion probe dropped".to_string())?;
    let gpu = gpu_task
        .await
        .map_err(|e| format!("GPU probe task failed: {e}"))?;

    let hints = HardwareHints {
        platform: std::env::consts::OS,
        total_memory_mb: platform::total_memory_bytes().map(|b| b / (1024 * 1024)),
        logical_cores: std::thread::available_parallelism()
            .ok()
            .map(|n| n.get() as u32),
        gpu_accelerated: gpu.accelerated,
        gpu_renderer: gpu.renderer,
        reduce_motion,
        elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
    };
    log::debug!(
        "[system:hints] platform={} ramMb={:?} cores={:?} gpuAccelerated={:?} renderer={:?} reduceMotion={:?} in {:.1} ms",
        hints.platform,
        hints.total_memory_mb,
        hints.logical_cores,
        hints.gpu_accelerated,
        hints.gpu_renderer,
        hints.reduce_motion,
        hints.elapsed_ms
    );
    Ok(hints)
}

// ── Pure classifiers (unit-tested on every platform) ──

/// `MemTotal:  32719088 kB` → bytes. `None` when the line is missing or
/// malformed.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn parse_meminfo_total_bytes(meminfo: &str) -> Option<u64> {
    let line = meminfo.lines().find(|l| l.starts_with("MemTotal:"))?;
    let mut parts = line["MemTotal:".len()..].split_whitespace();
    let value: u64 = parts.next()?.parse().ok()?;
    let multiplier = match parts.next() {
        Some(u) if u.eq_ignore_ascii_case("kB") => 1024,
        None => 1,
        Some(_) => return None,
    };
    value.checked_mul(multiplier).filter(|&b| b > 0)
}

/// `true` when a GL_RENDERER string names a CPU rasterizer.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn is_software_gl_renderer(renderer: &str) -> bool {
    let r = renderer.to_ascii_lowercase();
    [
        "llvmpipe",
        "softpipe",
        "swrast",
        "software rasterizer",
        "lavapipe",
        "swiftshader",
    ]
    .iter()
    .any(|s| r.contains(s))
}

/// EGL platforms for the Linux GPU probe (EGL_EXT_platform_base values).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EglPlatform {
    X11,
    Wayland,
    /// Mesa's window-system-less platform: says which driver a GPU would use,
    /// not what the session renders with, so it is only a last resort.
    Surfaceless,
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
impl EglPlatform {
    fn enum_value(self) -> u32 {
        match self {
            EglPlatform::X11 => 0x31D5,
            EglPlatform::Wayland => 0x31D8,
            EglPlatform::Surfaceless => 0x31DD,
        }
    }
}

/// Which EGL platforms to try, in order, to match the window system GTK uses
/// (`GDK_BACKEND=x11` forces X11/XWayland even on a Wayland session).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn egl_platform_order(
    gdk_backend: Option<&str>,
    wayland_session: bool,
    has_x_display: bool,
) -> Vec<EglPlatform> {
    let forced_x11 = gdk_backend.is_some_and(|b| b.split(',').next() == Some("x11"));
    let mut order = Vec::with_capacity(3);
    if wayland_session && !forced_x11 {
        order.push(EglPlatform::Wayland);
    }
    if has_x_display {
        order.push(EglPlatform::X11);
    }
    order.push(EglPlatform::Surfaceless);
    order
}

/// Microsoft's software adapter (WARP / "Microsoft Basic Render Driver").
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const MS_VENDOR_ID: u32 = 0x1414;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const MS_BASIC_RENDER_DEVICE_ID: u32 = 0x008c;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const DXGI_ADAPTER_FLAG_SOFTWARE: u32 = 2;

/// `true` when DXGI adapter 0 is a software adapter.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn is_software_dxgi_adapter(vendor_id: u32, device_id: u32, flags: u32) -> bool {
    flags & DXGI_ADAPTER_FLAG_SOFTWARE != 0
        || (vendor_id == MS_VENDOR_ID && device_id == MS_BASIC_RENDER_DEVICE_ID)
}

/// UTF-16 fixed buffer (DXGI `Description`) → `String`, stopping at NUL.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn utf16_until_nul(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end]).trim().to_string()
}

// ── Linux ──

#[cfg(target_os = "linux")]
mod platform {
    use super::{is_software_gl_renderer, parse_meminfo_total_bytes, GpuProbe};
    use gtk::prelude::*;
    use std::ffi::{c_char, CStr};

    pub fn total_memory_bytes() -> Option<u64> {
        let text = std::fs::read_to_string("/proc/meminfo").ok()?;
        parse_meminfo_total_bytes(&text)
    }

    /// GtkSettings `gtk-enable-animations` — the setting WebKitGTK maps to
    /// `prefers-reduced-motion`. GNOME/KDE sync it from their own settings via
    /// XSettings or the settings portal. Main thread only.
    pub fn reduce_motion() -> Option<bool> {
        let settings = gtk::Settings::default()?;
        let enabled: bool = settings.property("gtk-enable-animations");
        Some(!enabled)
    }

    use super::{egl_platform_order, EglPlatform};
    use std::ffi::c_void;
    use std::ptr::null_mut;

    const GL_RENDERER: u32 = 0x1F01;
    const EGL_NONE: i32 = 0x3038;
    const EGL_SURFACE_TYPE: i32 = 0x3033;
    const EGL_PBUFFER_BIT: i32 = 0x0001;
    const EGL_RENDERABLE_TYPE: i32 = 0x3040;
    const EGL_OPENGL_ES2_BIT: i32 = 0x0004;
    const EGL_WIDTH: i32 = 0x3057;
    const EGL_HEIGHT: i32 = 0x3056;
    const EGL_CONTEXT_CLIENT_VERSION: i32 = 0x3098;
    const EGL_OPENGL_ES_API: u32 = 0x30A0;

    type EglDisplay = *mut c_void;
    type EglPtr = *mut c_void;
    type GetPlatformDisplayExt = unsafe extern "C" fn(u32, *mut c_void, *const i32) -> EglDisplay;
    type Initialize = unsafe extern "C" fn(EglDisplay, *mut i32, *mut i32) -> u32;
    type BindApi = unsafe extern "C" fn(u32) -> u32;
    type ChooseConfig =
        unsafe extern "C" fn(EglDisplay, *const i32, *mut EglPtr, i32, *mut i32) -> u32;
    type CreateContext = unsafe extern "C" fn(EglDisplay, EglPtr, EglPtr, *const i32) -> EglPtr;
    type CreatePbuffer = unsafe extern "C" fn(EglDisplay, EglPtr, *const i32) -> EglPtr;
    type MakeCurrent = unsafe extern "C" fn(EglDisplay, EglPtr, EglPtr, EglPtr) -> u32;
    type Destroy = unsafe extern "C" fn(EglDisplay, EglPtr) -> u32;
    type Terminate = unsafe extern "C" fn(EglDisplay) -> u32;
    type GetProcAddress = unsafe extern "C" fn(*const c_char) -> *mut c_void;
    type GlGetString = unsafe extern "C" fn(u32) -> *const u8;

    /// Off the UI thread: open our own EGL display on the session's window
    /// system (X11 under Xvfb/X11, Wayland on a Wayland session — the same
    /// driver selection GTK and WebKit get), create a 1x1 pbuffer GLES
    /// context, and read GL_RENDERER. Mesa falls back to llvmpipe exactly
    /// where GTK/WebKit would (no DRI3 device, no GPU driver).
    pub fn probe_gpu() -> GpuProbe {
        let wayland = std::env::var_os("WAYLAND_DISPLAY").is_some()
            || std::env::var("XDG_SESSION_TYPE").is_ok_and(|v| v == "wayland");
        let order = egl_platform_order(
            std::env::var("GDK_BACKEND").ok().as_deref(),
            wayland,
            std::env::var_os("DISPLAY").is_some(),
        );
        let mut last_err = String::from("no EGL platform to try");
        for platform in order {
            match egl_renderer(platform) {
                Ok(renderer) => {
                    log::debug!("[system:hints] GL renderer via EGL {platform:?}: {renderer}");
                    return GpuProbe {
                        accelerated: Some(!is_software_gl_renderer(&renderer)),
                        renderer: Some(renderer),
                    };
                }
                Err(e) => {
                    log::debug!("[system:hints] EGL {platform:?} probe failed: {e}");
                    last_err = e;
                }
            }
        }
        log::debug!("[system:hints] GL renderer unavailable: {last_err}");
        GpuProbe {
            accelerated: None,
            renderer: None,
        }
    }

    fn egl_renderer(platform: EglPlatform) -> Result<String, String> {
        unsafe {
            let egl = libloading::Library::new("libEGL.so.1").map_err(|e| e.to_string())?;
            let gles = libloading::Library::new("libGLESv2.so.2").map_err(|e| e.to_string())?;
            macro_rules! sym {
                ($lib:expr, $ty:ty, $name:literal) => {
                    *$lib
                        .get::<$ty>(concat!($name, "\0").as_bytes())
                        .map_err(|e| format!("{}: {e}", $name))?
                };
            }
            let get_proc: GetProcAddress = sym!(egl, GetProcAddress, "eglGetProcAddress");
            let get_platform_display = get_proc(c"eglGetPlatformDisplayEXT".as_ptr());
            if get_platform_display.is_null() {
                return Err("eglGetPlatformDisplayEXT unavailable".into());
            }
            let get_platform_display: GetPlatformDisplayExt =
                std::mem::transmute(get_platform_display);
            let initialize: Initialize = sym!(egl, Initialize, "eglInitialize");
            let bind_api: BindApi = sym!(egl, BindApi, "eglBindAPI");
            let choose_config: ChooseConfig = sym!(egl, ChooseConfig, "eglChooseConfig");
            let create_context: CreateContext = sym!(egl, CreateContext, "eglCreateContext");
            let create_pbuffer: CreatePbuffer = sym!(egl, CreatePbuffer, "eglCreatePbufferSurface");
            let make_current: MakeCurrent = sym!(egl, MakeCurrent, "eglMakeCurrent");
            let destroy_surface: Destroy = sym!(egl, Destroy, "eglDestroySurface");
            let destroy_context: Destroy = sym!(egl, Destroy, "eglDestroyContext");
            let terminate: Terminate = sym!(egl, Terminate, "eglTerminate");
            let gl_get_string: GlGetString = sym!(gles, GlGetString, "glGetString");

            // A null native display makes the X11/Wayland platform open its
            // own default connection ($DISPLAY / $WAYLAND_DISPLAY), so nothing
            // is shared with GTK's connection on the UI thread.
            let dpy = get_platform_display(platform.enum_value(), null_mut(), std::ptr::null());
            if dpy.is_null() {
                return Err("no EGL display".into());
            }
            let (mut major, mut minor) = (0, 0);
            if initialize(dpy, &mut major, &mut minor) == 0 {
                return Err("eglInitialize failed".into());
            }
            let result = (|| {
                if bind_api(EGL_OPENGL_ES_API) == 0 {
                    return Err("eglBindAPI(GLES) failed".to_string());
                }
                let attrs = [
                    EGL_SURFACE_TYPE,
                    EGL_PBUFFER_BIT,
                    EGL_RENDERABLE_TYPE,
                    EGL_OPENGL_ES2_BIT,
                    EGL_NONE,
                ];
                let mut config: EglPtr = null_mut();
                let mut count = 0;
                if choose_config(dpy, attrs.as_ptr(), &mut config, 1, &mut count) == 0 || count < 1
                {
                    return Err("no pbuffer GLES2 config".into());
                }
                let ctx_attrs = [EGL_CONTEXT_CLIENT_VERSION, 2, EGL_NONE];
                let ctx = create_context(dpy, config, null_mut(), ctx_attrs.as_ptr());
                if ctx.is_null() {
                    return Err("eglCreateContext failed".into());
                }
                let pb_attrs = [EGL_WIDTH, 1, EGL_HEIGHT, 1, EGL_NONE];
                let surface = create_pbuffer(dpy, config, pb_attrs.as_ptr());
                let renderer = if surface.is_null() {
                    Err("eglCreatePbufferSurface failed".to_string())
                } else if make_current(dpy, surface, surface, ctx) == 0 {
                    Err("eglMakeCurrent failed".to_string())
                } else {
                    let ptr = gl_get_string(GL_RENDERER);
                    let r = if ptr.is_null() {
                        Err("glGetString(GL_RENDERER) returned null".to_string())
                    } else {
                        Ok(CStr::from_ptr(ptr as *const c_char)
                            .to_string_lossy()
                            .trim()
                            .to_string())
                    };
                    make_current(dpy, null_mut(), null_mut(), null_mut());
                    r
                };
                if !surface.is_null() {
                    destroy_surface(dpy, surface);
                }
                destroy_context(dpy, ctx);
                renderer
            })();
            terminate(dpy);
            result
        }
    }
}

// ── Windows ──

#[cfg(target_os = "windows")]
mod platform {
    use super::{is_software_dxgi_adapter, utf16_until_nul, GpuProbe};
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1};
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    use windows::Win32::UI::WindowsAndMessaging::{
        SystemParametersInfoW, SPI_GETCLIENTAREAANIMATION, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
    };

    pub fn total_memory_bytes() -> Option<u64> {
        let mut status = MEMORYSTATUSEX {
            dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        unsafe { GlobalMemoryStatusEx(&mut status) }.ok()?;
        (status.ullTotalPhys > 0).then_some(status.ullTotalPhys)
    }

    /// "Show animations in Windows" (Settings → Accessibility → Visual
    /// effects). WebView2 maps the same setting to `prefers-reduced-motion`.
    pub fn reduce_motion() -> Option<bool> {
        let mut enabled = windows::core::BOOL(1);
        unsafe {
            SystemParametersInfoW(
                SPI_GETCLIENTAREAANIMATION,
                0,
                Some(&mut enabled as *mut _ as *mut core::ffi::c_void),
                SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
            )
        }
        .ok()?;
        Some(!enabled.as_bool())
    }

    /// Adapter 0 is the default adapter D3D (and WebView2) renders on. On a
    /// machine without a GPU driver it is "Microsoft Basic Render Driver".
    pub fn probe_gpu() -> GpuProbe {
        let result: windows::core::Result<GpuProbe> = (|| {
            let factory: IDXGIFactory1 = unsafe { CreateDXGIFactory1()? };
            let adapter = unsafe { factory.EnumAdapters1(0)? };
            let desc = unsafe { adapter.GetDesc1()? };
            let software = is_software_dxgi_adapter(desc.VendorId, desc.DeviceId, desc.Flags);
            Ok(GpuProbe {
                accelerated: Some(!software),
                renderer: Some(utf16_until_nul(&desc.Description)),
            })
        })();
        result.unwrap_or_else(|e| {
            log::debug!("[system:hints] DXGI adapter probe failed: {e}");
            GpuProbe {
                accelerated: None,
                renderer: None,
            }
        })
    }
}

// ── macOS ──

#[cfg(target_os = "macos")]
mod platform {
    use super::GpuProbe;
    use std::ffi::{c_char, c_void, CStr};

    type Id = *mut c_void;
    type Sel = *mut c_void;

    #[link(name = "Metal", kind = "framework")]
    extern "C" {
        fn MTLCreateSystemDefaultDevice() -> Id;
    }
    #[link(name = "objc")]
    extern "C" {
        fn objc_getClass(name: *const c_char) -> Id;
        fn sel_registerName(name: *const c_char) -> Sel;
        fn objc_msgSend();
        fn objc_release(obj: Id);
    }
    extern "C" {
        fn sysctlbyname(
            name: *const c_char,
            oldp: *mut c_void,
            oldlenp: *mut usize,
            newp: *mut c_void,
            newlen: usize,
        ) -> i32;
    }

    unsafe fn send_id(obj: Id, sel: &CStr) -> Id {
        let f: unsafe extern "C" fn(Id, Sel) -> Id =
            std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(obj, sel_registerName(sel.as_ptr()))
    }

    unsafe fn send_bool(obj: Id, sel: &CStr) -> bool {
        let f: unsafe extern "C" fn(Id, Sel) -> i8 =
            std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(obj, sel_registerName(sel.as_ptr())) != 0
    }

    pub fn total_memory_bytes() -> Option<u64> {
        let mut value: u64 = 0;
        let mut len = std::mem::size_of::<u64>();
        let rc = unsafe {
            sysctlbyname(
                c"hw.memsize".as_ptr(),
                &mut value as *mut u64 as *mut c_void,
                &mut len,
                std::ptr::null_mut(),
                0,
            )
        };
        (rc == 0 && value > 0).then_some(value)
    }

    /// System Settings → Accessibility → Display → Reduce motion. WKWebView
    /// maps the same setting to `prefers-reduced-motion`.
    pub fn reduce_motion() -> Option<bool> {
        unsafe {
            let class = objc_getClass(c"NSWorkspace".as_ptr());
            if class.is_null() {
                return None;
            }
            let workspace = send_id(class, c"sharedWorkspace");
            if workspace.is_null() {
                return None;
            }
            Some(send_bool(
                workspace,
                c"accessibilityDisplayShouldReduceMotion",
            ))
        }
    }

    /// No Metal device means no GPU compositing for WKWebView either.
    pub fn probe_gpu() -> GpuProbe {
        unsafe {
            let device = MTLCreateSystemDefaultDevice();
            if device.is_null() {
                return GpuProbe {
                    accelerated: Some(false),
                    renderer: None,
                };
            }
            let name = send_id(device, c"name");
            let renderer = if name.is_null() {
                None
            } else {
                let utf8 = send_id(name, c"UTF8String") as *const c_char;
                (!utf8.is_null()).then(|| CStr::from_ptr(utf8).to_string_lossy().into_owned())
            };
            objc_release(device);
            GpuProbe {
                accelerated: Some(true),
                renderer,
            }
        }
    }
}

// ── Anything else: report nothing rather than guess ──

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
mod platform {
    use super::GpuProbe;

    pub fn total_memory_bytes() -> Option<u64> {
        None
    }
    pub fn reduce_motion() -> Option<bool> {
        None
    }
    pub fn probe_gpu() -> GpuProbe {
        GpuProbe {
            accelerated: None,
            renderer: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meminfo_total_in_kb() {
        let text = "MemTotal:       32719088 kB\nMemFree:         1234 kB\n";
        assert_eq!(parse_meminfo_total_bytes(text), Some(32_719_088 * 1024));
    }

    #[test]
    fn meminfo_total_not_first_line() {
        let text = "Foo: 1 kB\nMemTotal: 2048 kB\n";
        assert_eq!(parse_meminfo_total_bytes(text), Some(2048 * 1024));
    }

    #[test]
    fn meminfo_missing_or_malformed() {
        assert_eq!(parse_meminfo_total_bytes(""), None);
        assert_eq!(parse_meminfo_total_bytes("MemFree: 1 kB\n"), None);
        assert_eq!(parse_meminfo_total_bytes("MemTotal: abc kB\n"), None);
        assert_eq!(parse_meminfo_total_bytes("MemTotal: 12 MB\n"), None);
        assert_eq!(parse_meminfo_total_bytes("MemTotal: 0 kB\n"), None);
    }

    #[test]
    fn software_gl_renderers() {
        for r in [
            "llvmpipe (LLVM 19.1.7, 256 bits)",
            "softpipe",
            "Software Rasterizer",
            "Mesa swrast",
            "Google SwiftShader",
        ] {
            assert!(is_software_gl_renderer(r), "{r} should be software");
        }
    }

    #[test]
    fn hardware_gl_renderers() {
        for r in [
            "NVIDIA GeForce RTX 5090/PCIe/SSE2",
            "AMD Radeon RX 7900 XTX (radeonsi, navi31, LLVM 19.1.7, DRM 3.61)",
            "Mesa Intel(R) UHD Graphics 620 (KBL GT2)",
            "virgl (NVIDIA GeForce RTX 3080)",
        ] {
            assert!(!is_software_gl_renderer(r), "{r} should be hardware");
        }
    }

    #[test]
    fn egl_platform_order_follows_gdk_backend() {
        use EglPlatform::*;
        assert_eq!(
            egl_platform_order(None, false, true),
            vec![X11, Surfaceless]
        );
        assert_eq!(
            egl_platform_order(None, true, true),
            vec![Wayland, X11, Surfaceless]
        );
        assert_eq!(
            egl_platform_order(Some("x11"), true, true),
            vec![X11, Surfaceless]
        );
        assert_eq!(
            egl_platform_order(Some("wayland,x11"), true, true),
            vec![Wayland, X11, Surfaceless]
        );
        assert_eq!(
            egl_platform_order(None, true, false),
            vec![Wayland, Surfaceless]
        );
        assert_eq!(egl_platform_order(None, false, false), vec![Surfaceless]);
    }

    #[test]
    fn dxgi_basic_render_driver_is_software() {
        assert!(is_software_dxgi_adapter(0x1414, 0x8c, 0));
        assert!(is_software_dxgi_adapter(
            0x10de,
            0x2684,
            DXGI_ADAPTER_FLAG_SOFTWARE
        ));
        assert!(!is_software_dxgi_adapter(0x10de, 0x2684, 0));
        // Other Microsoft adapters (e.g. Hyper-V GPU-P) are not WARP.
        assert!(!is_software_dxgi_adapter(0x1414, 0x008e, 0));
    }

    #[test]
    fn utf16_description_stops_at_nul() {
        let mut buf = [0u16; 128];
        for (i, c) in "Microsoft Basic Render Driver".encode_utf16().enumerate() {
            buf[i] = c;
        }
        assert_eq!(utf16_until_nul(&buf), "Microsoft Basic Render Driver");
        assert_eq!(utf16_until_nul(&[]), "");
    }

    #[test]
    fn hints_serialize_camel_case_with_nulls() {
        let hints = HardwareHints {
            platform: "linux",
            total_memory_mb: Some(31952),
            logical_cores: Some(16),
            gpu_accelerated: None,
            gpu_renderer: None,
            reduce_motion: Some(false),
            elapsed_ms: 1.5,
        };
        let json = serde_json::to_value(&hints).unwrap();
        assert_eq!(json["totalMemoryMb"], 31952);
        assert_eq!(json["logicalCores"], 16);
        assert!(json["gpuAccelerated"].is_null());
        assert_eq!(json["reduceMotion"], false);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_reads_real_meminfo() {
        assert!(platform::total_memory_bytes().is_some_and(|b| b > 64 * 1024 * 1024));
    }
}
