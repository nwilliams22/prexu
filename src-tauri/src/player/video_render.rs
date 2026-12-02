//! Path C3d (prexu-60mz.4) — Increment 2: the GPU video-render primitives that
//! back mpv's libmpv2 `RenderContext`, lifted from the proven C3b spike
//! (`spike/dcomp-hwdec`) into the app and rewired onto the *secure* ANGLE loader
//! ([`crate::player::angle_loader`]) instead of the spike's bare-name DLL loads.
//!
//! Three pieces, in render order:
//!   1. [`create_shared_texture`] — a `D3D11_RESOURCE_MISC_SHARED` BGRA texture.
//!      mpv draws into it through ANGLE (its GL FBO aliases this exact texture
//!      via the EGL D3D share-handle extension), and we `CopyResource` it into
//!      the composition swapchain backbuffer each frame.
//!   2. [`AngleGl`] — the ANGLE EGL/GLES context plus the share-handle→FBO
//!      bridge. Owns the GL context, which is thread-affine: in Inc3 a dedicated
//!      render thread constructs and drives this.
//!   3. [`create_video_swapchain`] — a `CreateSwapChainForComposition` swapchain
//!      whose backbuffer is presented on the DComp *video* visual (below the
//!      webview visual). Built in Inc2 by [`crate::player::composition_host`].
//!
//! Inc2 wires (1)+(3) into the composition tree and compiles (2) in; the mpv
//! render loop that actually drives all three lands in Inc3, at which point the
//! module-level `dead_code` allow below comes off.
#![cfg(target_os = "windows")]

use std::ffi::c_void;
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use khronos_egl as egl;
use libloading::Library;
use tauri::AppHandle;
use libmpv2::render::{OpenGLInitParams, RenderContext, RenderParam, RenderParamApiType};
use libmpv2::Mpv;

use windows::core::{Interface, BOOL};
use windows::Win32::Foundation::HANDLE;
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_UNKNOWN;
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_SDK_VERSION,
    ID3D11Device, ID3D11DeviceContext, ID3D11Query, ID3D11Texture2D, D3D11_BIND_RENDER_TARGET,
    D3D11_BIND_SHADER_RESOURCE, D3D11_QUERY_DESC, D3D11_QUERY_EVENT, D3D11_RESOURCE_MISC_SHARED,
    D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_ALPHA_MODE_IGNORE, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_UNKNOWN, DXGI_SAMPLE_DESC,
};
use windows::Win32::Graphics::Dxgi::{
    IDXGIDevice, IDXGIFactory2, IDXGIResource, IDXGISwapChain1, DXGI_SCALING_STRETCH,
    DXGI_SWAP_CHAIN_DESC1, DXGI_SWAP_CHAIN_FLAG, DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL,
    DXGI_USAGE_RENDER_TARGET_OUTPUT,
};

use crate::player::angle_loader;

mod pixel_probe;

// ── D3D11 / DXGI surfaces ────────────────────────────────────────────────────

/// Shared BGRA render-target texture. mpv's GL FBO aliases this via ANGLE's
/// EGL D3D-share-handle import; we copy it into the swapchain backbuffer each
/// frame. `MISC_SHARED` is what makes the share handle obtainable.
pub fn create_shared_texture(
    device: &ID3D11Device,
    width: u32,
    height: u32,
) -> windows::core::Result<(ID3D11Texture2D, HANDLE)> {
    let desc = D3D11_TEXTURE2D_DESC {
        Width: width,
        Height: height,
        MipLevels: 1,
        ArraySize: 1,
        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
        Usage: D3D11_USAGE_DEFAULT,
        BindFlags: (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32,
        CPUAccessFlags: 0,
        MiscFlags: D3D11_RESOURCE_MISC_SHARED.0 as u32,
    };
    let mut tex: Option<ID3D11Texture2D> = None;
    unsafe { device.CreateTexture2D(&desc, None, Some(&mut tex))? };
    let tex = tex.ok_or_else(|| windows::core::Error::from(windows::Win32::Foundation::E_FAIL))?;
    let dxgi_res: IDXGIResource = tex.cast()?;
    let share_handle = unsafe { dxgi_res.GetSharedHandle()? };
    log::info!(
        "[player:video] shared BGRA texture {}x{} handle={:?}",
        width,
        height,
        share_handle.0
    );
    Ok((tex, share_handle))
}

/// Composition swapchain backing the DComp *video* visual; mpv frames are copied
/// into its backbuffer and `Present`ed. `STRETCH` + `FLIP_SEQUENTIAL` +
/// `ALPHA_IGNORE` match the C3b spike that was verified on a real GPU.
pub fn create_video_swapchain(
    device: &ID3D11Device,
    width: u32,
    height: u32,
) -> windows::core::Result<IDXGISwapChain1> {
    let dxgi_device: IDXGIDevice = device.cast()?;
    let adapter = unsafe { dxgi_device.GetAdapter()? };
    let factory: IDXGIFactory2 = unsafe { adapter.GetParent()? };
    let desc = DXGI_SWAP_CHAIN_DESC1 {
        Width: width,
        Height: height,
        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
        Stereo: BOOL::from(false),
        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
        BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
        BufferCount: 2,
        Scaling: DXGI_SCALING_STRETCH,
        SwapEffect: DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL,
        AlphaMode: DXGI_ALPHA_MODE_IGNORE,
        Flags: 0,
    };
    let sc = unsafe { factory.CreateSwapChainForComposition(device, &desc, None)? };
    log::info!("[player:video] composition swapchain {}x{} created", width, height);
    Ok(sc)
}

// ── ANGLE EGL/GLES context + shared-texture → GL FBO bridge ───────────────────
//
// Lifted from spike/dcomp-hwdec/src/egl_angle.rs (verified on a real GPU in
// C3b). The one deliberate change for the app: ANGLE is loaded through the
// hardened, Authenticode-verified loader, never by bare DLL name.

// ANGLE extension enum (eglext_angle.h): accepted as <buftype> by
// eglCreatePbufferFromClientBuffer. Value from the Khronos EGL registry.
const EGL_D3D_TEXTURE_2D_SHARE_HANDLE_ANGLE: egl::Enum = 0x3200;

type GLenumT = u32;
type GLuintT = u32;
type GLintT = i32;
type GLsizeiT = i32;

const GL_TEXTURE_2D: GLenumT = 0x0DE1;
const GL_FRAMEBUFFER: GLenumT = 0x8D40;
const GL_COLOR_ATTACHMENT0: GLenumT = 0x8CE0;
const GL_FRAMEBUFFER_COMPLETE: GLenumT = 0x8CD5;

type PfnGenTextures = extern "system" fn(GLsizeiT, *mut GLuintT);
type PfnBindTexture = extern "system" fn(GLenumT, GLuintT);
type PfnDeleteTextures = extern "system" fn(GLsizeiT, *const GLuintT);
type PfnGenFramebuffers = extern "system" fn(GLsizeiT, *mut GLuintT);
type PfnBindFramebuffer = extern "system" fn(GLenumT, GLuintT);
type PfnDeleteFramebuffers = extern "system" fn(GLsizeiT, *const GLuintT);
type PfnFramebufferTexture2D = extern "system" fn(GLenumT, GLenumT, GLenumT, GLuintT, GLintT);
type PfnCheckFramebufferStatus = extern "system" fn(GLenumT) -> GLenumT;
type PfnFinish = extern "system" fn();
type PfnGetError = extern "system" fn() -> GLenumT;

/// Process-global resolver so libmpv2's `OpenGLInitParams.get_proc_address` (a
/// plain `fn` pointer with no captured state) can reach the live EGL instance.
/// Set once in [`AngleGl::create`].
static RESOLVER: OnceLock<ProcResolver> = OnceLock::new();

struct ProcResolver {
    egl: egl::DynamicInstance<egl::EGL1_4>,
    // ANGLE's libGLESv2: some core GL entry points are NOT returned by
    // eglGetProcAddress on Windows ANGLE; fall back to GetProcAddress on the
    // loaded GLESv2 module.
    glesv2: Library,
}

// The libraries hold raw OS handles; the resolver is only ever read, and the GL
// context that uses it is thread-affine (owned by the render thread).
unsafe impl Send for ProcResolver {}
unsafe impl Sync for ProcResolver {}

/// Called by mpv (via `OpenGLInitParams.get_proc_address`) AND by us to load the
/// FBO entry points. Tries `eglGetProcAddress` first, then the GLESv2 module.
pub fn resolve_gl_proc(name: &str) -> *mut c_void {
    let Some(r) = RESOLVER.get() else {
        log::error!("[player:video] resolve_gl_proc('{name}') before AngleGl::create");
        return std::ptr::null_mut();
    };
    if let Some(f) = r.egl.get_proc_address(name) {
        // fn pointer -> data pointer: must go via *const () (a direct fn->*mut
        // cast is rejected by rustc).
        return f as *const () as *mut c_void;
    }
    // Fallback: GetProcAddress on libGLESv2 for core entry points ANGLE's
    // eglGetProcAddress may not return.
    let cname = format!("{name}\0");
    unsafe {
        match r.glesv2.get::<extern "system" fn()>(cname.as_bytes()) {
            Ok(sym) => *sym as *const () as *mut c_void,
            Err(_) => {
                log::trace!("[player:video] '{name}' not found via egl or GLESv2");
                std::ptr::null_mut()
            }
        }
    }
}

fn load<T: Copy>(name: &str) -> Result<T, String> {
    let p = resolve_gl_proc(name);
    if p.is_null() {
        return Err(format!("GL proc '{name}' unresolved"));
    }
    // SAFETY: T is always a fn-pointer type the size of a pointer.
    Ok(unsafe { std::mem::transmute_copy::<*mut c_void, T>(&p) })
}

/// Load ANGLE (securely) and publish the process-global EGL resolver, once.
/// Idempotent: returns the existing instance on every call after the first, so
/// repeated player init/destroy cycles each get a usable EGL instance instead of
/// failing on a second set. If two threads race, the loser drops its instance
/// and uses the winner's.
fn ensure_resolver() -> Result<&'static egl::DynamicInstance<egl::EGL1_4>, String> {
    if let Some(r) = RESOLVER.get() {
        return Ok(&r.egl);
    }
    // SECURE load: absolute path + SHA-256 pin + Authenticode, no bare name.
    let (egl_lib, glesv2) = angle_loader::load_verified_angle()?;
    let egl_lib: Library = egl_lib.into();
    let glesv2: Library = glesv2.into();
    let egl_inst = unsafe { egl::DynamicInstance::<egl::EGL1_4>::load_required_from(egl_lib) }
        .map_err(|e| format!("DynamicInstance load: {e}"))?;
    // Ignore a set race: another thread winning is fine — we use whatever's set.
    let _ = RESOLVER.set(ProcResolver { egl: egl_inst, glesv2 });
    log::info!("[player:video] ANGLE libEGL/libGLESv2 loaded (verified)");
    Ok(&RESOLVER.get().unwrap().egl)
}

// Bind ANGLE to the texture producer adapter instead of independently picking
// a default adapter (which can differ on hybrid GPUs and virtual displays).
// https://chromium.googlesource.com/angle/angle/+/main/extensions/EGL_ANGLE_device_creation_d3d11.txt
const EGL_D3D11_DEVICE_ANGLE: egl::Int = 0x33A1;
const EGL_PLATFORM_DEVICE_EXT: egl::Enum = 0x313F;
type CreateDevice = extern "system" fn(egl::Int, *mut c_void, *const isize) -> *mut c_void;
type ReleaseDevice = extern "system" fn(*mut c_void) -> egl::Boolean;
type GetPlatformDisplay =
    extern "system" fn(egl::Enum, *mut c_void, *const egl::Int) -> *mut c_void;

struct AngleDisplay {
    egl: &'static egl::DynamicInstance<egl::EGL1_4>,
    device: *mut c_void,
    display: Option<egl::Display>,
    release_device: ReleaseDevice,
    _render_device: ID3D11Device,
}

impl AngleDisplay {
    fn create(device: &ID3D11Device) -> Result<Self, String> {
        let egl = ensure_resolver()?;
        let extensions = egl
            .query_string(None, egl::EXTENSIONS)
            .map_err(|e| format!("eglQueryString client extensions: {e}"))?
            .to_string_lossy();
        for required in [
            "EGL_ANGLE_device_creation",
            "EGL_ANGLE_device_creation_d3d11",
            "EGL_EXT_platform_device",
        ] {
            if !extensions
                .split_whitespace()
                .any(|extension| extension == required)
            {
                return Err(format!("ANGLE missing required extension {required}"));
            }
        }
        // Match the adapter, but keep ANGLE's immediate-context state separate
        // from DirectComposition and the swapchain-copy device. Sharing that
        // context lets either renderer invalidate the other's cached D3D state.
        let dxgi: IDXGIDevice = device
            .cast()
            .map_err(|e| format!("D3D11 DXGI device: {e}"))?;
        let adapter = unsafe { dxgi.GetAdapter() }.map_err(|e| format!("D3D11 adapter: {e}"))?;
        let desc =
            unsafe { adapter.GetDesc() }.map_err(|e| format!("D3D11 adapter description: {e}"))?;
        let mut render_device = None;
        unsafe {
            D3D11CreateDevice(
                &adapter,
                D3D_DRIVER_TYPE_UNKNOWN,
                Default::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut render_device),
                None,
                None,
            )
        }
        .map_err(|e| format!("D3D11 ANGLE device on texture adapter: {e}"))?;
        let render_device = render_device.ok_or("D3D11 ANGLE device was null")?;
        let create_device: CreateDevice = load("eglCreateDeviceANGLE")?;
        let release_device: ReleaseDevice = load("eglReleaseDeviceANGLE")?;
        let get_display: GetPlatformDisplay = load("eglGetPlatformDisplayEXT")?;
        let native = create_device(
            EGL_D3D11_DEVICE_ANGLE,
            render_device.as_raw(),
            std::ptr::null(),
        );
        if native.is_null() {
            return Err(format!(
                "eglCreateDeviceANGLE(D3D11): {:?}",
                egl.get_error()
            ));
        }
        let mut owner = Self {
            egl,
            device: native,
            display: None,
            release_device,
            _render_device: render_device,
        };
        let raw_display = get_display(EGL_PLATFORM_DEVICE_EXT, native, std::ptr::null());
        if raw_display.is_null() {
            return Err(format!(
                "eglGetPlatformDisplayEXT(device): {:?}",
                egl.get_error()
            ));
        }
        let display = unsafe { egl::Display::from_ptr(raw_display) };
        owner.display = Some(display);
        let (major, minor) = egl
            .initialize(display)
            .map_err(|e| format!("eglInitialize(device): {e}"))?;
        let name_end = desc
            .Description
            .iter()
            .position(|c| *c == 0)
            .unwrap_or(desc.Description.len());
        log::info!("[player:video] EGL {major}.{minor} bound to separate D3D11 device on texture adapter={} luid={:08x}:{:08x}",
            String::from_utf16_lossy(&desc.Description[..name_end]),
            desc.AdapterLuid.HighPart as u32, desc.AdapterLuid.LowPart);
        Ok(owner)
    }
}

impl Drop for AngleDisplay {
    fn drop(&mut self) {
        if let Some(display) = self.display {
            let _ = self.egl.terminate(display);
        }
        (self.release_device)(self.device);
    }
}

/// ANGLE EGL/GLES context bound to the shared D3D11 texture as a GL FBO. Owns
/// the GL context (thread-affine — construct and drive from one thread).
pub struct AngleGl {
    egl: &'static egl::DynamicInstance<egl::EGL1_4>,
    display: egl::Display,
    config: egl::Config,
    context: egl::Context,
    width: i32,
    height: i32,
    // Current render target, rebuilt on resize. `0` means none yet.
    fbo: GLuintT,
    tex: GLuintT,
    // The texture-backed pbuffer the FBO draws into; must outlive rendering and
    // be destroyed before re-importing at a new size.
    pbuffer: Option<egl::Surface>,
    // Released after the context and target, including on initialization errors.
    _display_owner: AngleDisplay,
}

impl AngleGl {
    /// Load ANGLE (securely), bind the texture producer adapter, and choose an
    /// ES2-capable pbuffer config, and create the context.
    pub fn create(device: &ID3D11Device, width: i32, height: i32) -> Result<Self, String> {
        // The ANGLE libraries + EGL instance are process-global and loaded once
        // (idempotent): a player can init→destroy→re-init many times (warmup
        // probe, then each playback), and every render thread builds a fresh
        // context over the SAME EGL instance.
        let egl = ensure_resolver()?;

        let display_owner = AngleDisplay::create(device)?;
        let display = display_owner.display.expect("initialized ANGLE display");

        egl.bind_api(egl::OPENGL_ES_API)
            .map_err(|e| format!("eglBindAPI ES: {e}"))?;

        #[rustfmt::skip]
        let cfg_attrs = [
            egl::SURFACE_TYPE,    egl::PBUFFER_BIT,
            egl::RENDERABLE_TYPE, egl::OPENGL_ES2_BIT,
            egl::RED_SIZE,   8,
            egl::GREEN_SIZE, 8,
            egl::BLUE_SIZE,  8,
            egl::ALPHA_SIZE, 8,
            // Bindable as an RGBA texture (needed for the texture-backed pbuffer).
            egl::BIND_TO_TEXTURE_RGBA, egl::TRUE as egl::Int,
            egl::NONE,
        ];
        let config = egl
            .choose_first_config(display, &cfg_attrs)
            .map_err(|e| format!("eglChooseConfig: {e}"))?
            .ok_or_else(|| "no matching EGL config".to_string())?;

        let ctx_attrs = [egl::CONTEXT_CLIENT_VERSION, 2, egl::NONE];
        let context = egl
            .create_context(display, config, None, &ctx_attrs)
            .map_err(|e| format!("eglCreateContext: {e}"))?;
        log::info!("[player:video] EGL context created (ES2)");

        Ok(Self {
            egl,
            display,
            config,
            context,
            width,
            height,
            fbo: 0,
            tex: 0,
            pbuffer: None,
            _display_owner: display_owner,
        })
    }

    /// Import a D3D11 shared texture (size `w`x`h`) into ANGLE as a texture-backed
    /// pbuffer, bind it to a GL texture, attach to a new FBO, and return the FBO
    /// id. Re-runnable: any previous target (fbo/tex/pbuffer) is released first,
    /// so this doubles as the resize path.
    ///
    /// `share_handle` is the HANDLE from `IDXGIResource::GetSharedHandle` cast to
    /// a pointer (the EGLClientBuffer ANGLE expects for buftype
    /// `EGL_D3D_TEXTURE_2D_SHARE_HANDLE_ANGLE`).
    pub fn import_share_handle_as_fbo(
        &mut self,
        share_handle: *mut c_void,
        w: i32,
        h: i32,
    ) -> Result<i32, String> {
        // Drop any prior target before importing the new one (resize).
        self.release_target();
        self.width = w;
        self.height = h;

        #[rustfmt::skip]
        let surf_attrs = [
            egl::WIDTH,          self.width,
            egl::HEIGHT,         self.height,
            egl::TEXTURE_TARGET, egl::TEXTURE_2D,
            egl::TEXTURE_FORMAT, egl::TEXTURE_RGBA,
            egl::NONE,
        ];
        let client_buffer = unsafe { egl::ClientBuffer::from_ptr(share_handle) };
        let pbuffer = self
            .egl
            .create_pbuffer_from_client_buffer(
                self.display,
                EGL_D3D_TEXTURE_2D_SHARE_HANDLE_ANGLE,
                client_buffer,
                self.config,
                &surf_attrs,
            )
            .map_err(|e| format!("eglCreatePbufferFromClientBuffer (ANGLE D3D share): {e}"))?;

        // Make the imported pbuffer current so GL calls + eglBindTexImage hit the
        // right surface/context.
        self.egl
            .make_current(self.display, Some(pbuffer), Some(pbuffer), Some(self.context))
            .map_err(|e| format!("eglMakeCurrent(pbuffer): {e}"))?;

        // Resolve GL entry points now that a context is current.
        let gen_textures: PfnGenTextures = load("glGenTextures")?;
        let bind_texture: PfnBindTexture = load("glBindTexture")?;
        let gen_framebuffers: PfnGenFramebuffers = load("glGenFramebuffers")?;
        let bind_framebuffer: PfnBindFramebuffer = load("glBindFramebuffer")?;
        let framebuffer_texture_2d: PfnFramebufferTexture2D = load("glFramebufferTexture2D")?;
        let check_fb: PfnCheckFramebufferStatus = load("glCheckFramebufferStatus")?;
        let get_error: PfnGetError = load("glGetError")?;

        let mut tex: GLuintT = 0;
        gen_textures(1, &mut tex);
        bind_texture(GL_TEXTURE_2D, tex);
        self.egl
            .bind_tex_image(self.display, pbuffer, egl::BACK_BUFFER)
            .map_err(|e| format!("eglBindTexImage: {e}"))?;

        let mut fbo: GLuintT = 0;
        gen_framebuffers(1, &mut fbo);
        bind_framebuffer(GL_FRAMEBUFFER, fbo);
        framebuffer_texture_2d(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex, 0);
        let status = check_fb(GL_FRAMEBUFFER);
        let err = get_error();
        if status != GL_FRAMEBUFFER_COMPLETE {
            return Err(format!(
                "FBO incomplete: status=0x{status:04X} glError=0x{err:04X}"
            ));
        }
        log::info!("[player:video] FBO {fbo} complete over shared texture {w}x{h} (glError=0x{err:04X})");

        self.tex = tex;
        self.fbo = fbo;
        self.pbuffer = Some(pbuffer);
        Ok(fbo as i32)
    }

    /// Delete the current FBO + GL texture and release/destroy the pbuffer.
    /// Safe to call with nothing imported. The context must be current on the
    /// calling (render) thread — it is, throughout the render loop.
    fn release_target(&mut self) {
        if self.fbo != 0 {
            if let Ok(del) = load::<PfnDeleteFramebuffers>("glDeleteFramebuffers") {
                del(1, &self.fbo);
            }
            self.fbo = 0;
        }
        if let Some(pb) = self.pbuffer.take() {
            let _ = self.egl.release_tex_image(self.display, pb, egl::BACK_BUFFER);
            let _ = self.egl.destroy_surface(self.display, pb);
        }
        if self.tex != 0 {
            if let Ok(del) = load::<PfnDeleteTextures>("glDeleteTextures") {
                del(1, &self.tex);
            }
            self.tex = 0;
        }
    }

    /// Flush GL so mpv's draw completes before the swapchain `CopyResource`.
    pub fn finish(&self) {
        if let Ok(finish) = load::<PfnFinish>("glFinish") {
            finish();
        }
    }
}

impl Drop for AngleGl {
    /// Release the EGL context + imported pbuffer. Runs on the render thread that
    /// owns the (thread-affine) context, when `render_loop` returns at teardown.
    /// Without this, each player init→destroy cycle would leak a context + a
    /// pbuffer over the shared texture. The owned display/device are released
    /// after this body; only the DLL resolver remains process-global.
    fn drop(&mut self) {
        self.release_target();
        let _ = self.egl.make_current(self.display, None, None, None);
        let _ = self.egl.destroy_context(self.display, self.context);
        log::debug!("[player:video] AngleGl released (context + target)");
    }
}

// ── Surface hand-off: main thread → render thread ─────────────────────────────
//
// The DComp tree, swapchain, and shared texture are all built on the MAIN thread
// (in `composition_host::install`, at window-creation time). The mpv render
// thread is spawned later, from `ensure_init` on a tokio worker (first playback).
// This slot carries the GPU surfaces across that gap. `windows` COM interfaces
// are `Send + Sync`; only `HANDLE` is not, so the bundle gets a manual `Send`.

/// GPU surfaces the render thread needs: our D3D11 device (for the immediate
/// context that copies frames), the composition swapchain it presents into, the
/// shared texture mpv draws into via ANGLE, and that texture's share handle.
///
/// `Clone` is a COM refcount bump (+ a `Copy` of the share handle), so each
/// player init can cheaply claim its own references while the originals stay
/// alive in the DComp tree.
#[derive(Clone)]
pub struct VideoSurfaces {
    pub device: ID3D11Device,
    pub swapchain: IDXGISwapChain1,
    pub shared_tex: ID3D11Texture2D,
    pub share_handle: HANDLE,
    pub width: u32,
    pub height: u32,
}

// SAFETY: the COM interfaces are `Send`; `HANDLE` is a global D3D share handle
// that is valid process-wide and only read on the render thread. The bundle is
// produced on the main thread and consumed once on the render thread — never
// aliased across threads simultaneously.
unsafe impl Send for VideoSurfaces {}

/// Set by `composition_host::install` (main thread), taken by `ensure_init`
/// (worker) when it starts the render thread. `None` until install runs.
static PENDING_SURFACES: Mutex<Option<VideoSurfaces>> = Mutex::new(None);

/// Publish the GPU surfaces for the render thread to claim. Overwrites any prior
/// (a re-install replaces stale surfaces).
pub fn publish_surfaces(surfaces: VideoSurfaces) {
    match PENDING_SURFACES.lock() {
        Ok(mut slot) => {
            *slot = Some(surfaces);
            log::info!("[player:video] surfaces published for render thread");
        }
        Err(e) => log::error!("[player:video] publish_surfaces lock poisoned: {e}"),
    }
}

/// Claim a clone of the published GPU surfaces, LEAVING them in place so the
/// next player init (warmup probe, then each playback) can claim again. Returns
/// `None` only if composition hosting never installed them (install failed/didn't
/// run), in which case the caller has no video target and skips the render thread.
pub fn claim_surfaces() -> Option<VideoSurfaces> {
    match PENDING_SURFACES.lock() {
        Ok(slot) => slot.clone(),
        Err(e) => {
            log::error!("[player:video] claim_surfaces lock poisoned: {e}");
            None
        }
    }
}

// ── Render thread ─────────────────────────────────────────────────────────────

/// Composition-swapchain frames are not flipped at present time (unlike a
/// windowed swapchain), so mpv must NOT flip either. Settled in the C0/C3b spike.
const RENDER_FLIP: bool = false;

/// Fallback wait so a missed wake (or a stop racing a wake) can never hang
/// teardown longer than this.
const WAIT_TIMEOUT: Duration = Duration::from_millis(100);

/// mpv resolves GL entry points through this (a plain `fn`, no captured state) →
/// the process-global ANGLE resolver.
fn get_proc_address(_ctx: &(), name: &str) -> *mut c_void {
    resolve_gl_proc(name)
}

/// Cross-thread wake/stop signal for the render loop. mpv's render-update
/// callback raises `wake`; teardown raises `stop`.
struct RenderSignal {
    state: Mutex<SignalState>,
    cv: Condvar,
}

struct SignalState {
    wake: bool,
    stop: bool,
    /// Latest requested client size (physical px). Coalesced: only the most
    /// recent matters, so a resize burst collapses to one rebuild.
    pending_resize: Option<(u32, u32)>,
}

#[derive(PartialEq, Eq)]
enum WaitVerdict {
    Frame,
    /// No wake arrived within `WAIT_TIMEOUT`. The loop is alive but mpv pushed
    /// no frame — used by the prexu-3fxj freeze diagnostics to tell "wakes
    /// stopped" apart from "frames render but don't display".
    Timeout,
    Stop,
}

impl RenderSignal {
    fn new() -> Self {
        Self {
            state: Mutex::new(SignalState { wake: false, stop: false, pending_resize: None }),
            cv: Condvar::new(),
        }
    }

    /// Raised by mpv's update callback (any thread). MUST NOT call any mpv API —
    /// it only flips a flag and notifies, per the libmpv render-callback contract.
    fn wake(&self) {
        if let Ok(mut s) = self.state.lock() {
            s.wake = true;
            self.cv.notify_one();
        }
    }

    /// Request the render thread rebuild its surfaces at `w`x`h` (main thread,
    /// from the throttled geometry path). Coalesces; wakes the loop.
    fn request_resize(&self, w: u32, h: u32) {
        if let Ok(mut s) = self.state.lock() {
            s.pending_resize = Some((w, h));
            s.wake = true;
            self.cv.notify_one();
        }
    }

    /// Take the latest pending resize, if any (render thread).
    fn take_resize(&self) -> Option<(u32, u32)> {
        self.state.lock().ok().and_then(|mut s| s.pending_resize.take())
    }

    fn request_stop(&self) {
        if let Ok(mut s) = self.state.lock() {
            s.stop = true;
            self.cv.notify_one();
        }
    }

    /// Block until a frame is signalled or stop is requested.
    fn wait(&self) -> WaitVerdict {
        let Ok(mut s) = self.state.lock() else {
            return WaitVerdict::Stop;
        };
        loop {
            if s.stop {
                return WaitVerdict::Stop;
            }
            if s.wake {
                s.wake = false;
                return WaitVerdict::Frame;
            }
            match self.cv.wait_timeout(s, WAIT_TIMEOUT) {
                Ok((guard, wt)) => {
                    s = guard;
                    if wt.timed_out() {
                        return WaitVerdict::Timeout;
                    }
                }
                Err(_) => return WaitVerdict::Stop,
            }
        }
    }
}

/// Owns the mpv→DComp render thread. Drop (or [`stop`](Self::stop)) signals the
/// loop and joins it, which frees the `RenderContext` before the caller releases
/// its `Arc<Mpv>` — the ordering `mpv_render_context_free` before
/// `mpv_terminate_destroy` requires.
pub struct VideoRenderThread {
    signal: Arc<RenderSignal>,
    handle: Option<JoinHandle<()>>,
}

impl VideoRenderThread {
    /// Spawn the render thread. `mpv` is cloned so the thread keeps mpv alive
    /// for as long as its `RenderContext` exists; teardown stops+joins this
    /// thread before the final `Arc<Mpv>` drops.
    pub fn start(mpv: Arc<Mpv>, surfaces: VideoSurfaces, app: AppHandle) -> Result<Self, String> {
        let signal = Arc::new(RenderSignal::new());
        let signal_for_thread = Arc::clone(&signal);
        let handle = super::render_startup::spawn_ready("prexu-video-render", move |ready| {
            if let Err(e) = render_loop(mpv, surfaces, signal_for_thread, app, &ready) {
                let _ = ready.send(Err(e.clone()));
                log::error!("[player:video] render thread error: {e}");
            }
            log::info!("[player:video] render thread exited");
        })?;
        Ok(Self { signal, handle: Some(handle) })
    }

    /// Ask the render thread to rebuild its surfaces at the new client size.
    /// Cheap + coalesced; safe to call at the geometry event rate.
    pub fn request_resize(&self, width: u32, height: u32) {
        self.signal.request_resize(width, height);
    }

    /// Signal stop and join. Idempotent-safe via `Drop`.
    pub fn stop(mut self) {
        self.shutdown();
    }

    fn shutdown(&mut self) {
        self.signal.request_stop();
        if let Some(h) = self.handle.take() {
            if h.join().is_err() {
                log::warn!("[player:video] render thread join failed (panicked)");
            }
        }
    }
}

impl Drop for VideoRenderThread {
    fn drop(&mut self) {
        if self.handle.is_some() {
            self.shutdown();
        }
    }
}

/// The render thread body: own the ANGLE GL context + mpv `RenderContext`, then
/// each woken frame: `update` → `render` into the shared texture → `CopyResource`
/// into the swapchain backbuffer → `Present`. Presenting a composition swapchain
/// updates the DComp video visual without a per-frame `Commit`.
fn render_loop(
    mpv: Arc<Mpv>,
    surfaces: VideoSurfaces,
    signal: Arc<RenderSignal>,
    app: AppHandle,
    ready: &std::sync::mpsc::Sender<Result<(), String>>,
) -> Result<(), String> {
    let VideoSurfaces { device, swapchain, mut shared_tex, share_handle, width, height } = surfaces;
    let mut cur_w = width;
    let mut cur_h = height;
    let mut fbo;

    // The immediate context is used ONLY on this thread (the main thread never
    // touches it after resource creation), so single-threaded use is sound even
    // though ID3D11DeviceContext is not free-threaded.
    let ctx: ID3D11DeviceContext =
        unsafe { device.GetImmediateContext() }.map_err(|e| format!("GetImmediateContext: {e:?}"))?;

    // ANGLE and the copy context use separate devices on the same adapter.
    // glFinish completes the producer's writes, but CopyResource is asynchronous:
    // the next ANGLE frame must not clear/overwrite the texture while this device
    // is still reading it. Fence the consumer before allowing another GL render.
    let mut copy_fence = None;
    unsafe {
        device.CreateQuery(
            &D3D11_QUERY_DESC {
                Query: D3D11_QUERY_EVENT,
                MiscFlags: 0,
            },
            Some(&mut copy_fence),
        )
    }
    .map_err(|e| format!("CreateQuery(copy fence): {e:?}"))?;
    let copy_fence = copy_fence.ok_or("CreateQuery(copy fence) returned no query")?;

    // ANGLE GL context is thread-affine — created and driven entirely here.
    let mut gl = AngleGl::create(&device, width as i32, height as i32)?;
    fbo = gl.import_share_handle_as_fbo(share_handle.0, width as i32, height as i32)?;

    // RenderContext over the live mpv handle. The handle is internally
    // synchronized and `mpv` outlives this thread (our Arc clone keeps it alive;
    // teardown joins us before its final Arc drops), so aliasing it here is sound.
    let mut render = {
        let handle = unsafe { &mut *mpv.ctx.as_ptr() };
        RenderContext::new(
            handle,
            vec![
                RenderParam::ApiType(RenderParamApiType::OpenGl),
                RenderParam::InitParams(OpenGLInitParams { get_proc_address, ctx: () }),
            ],
        )
        .map_err(|e| format!("RenderContext::new: {e:?}"))?
    };

    // Wake this loop whenever mpv has a new frame or needs a redraw.
    {
        let sig = Arc::clone(&signal);
        render.set_update_callback(move || sig.wake());
    }
    // loadfile must not reach vo=libmpv until its render context exists.
    // App warmup hides this race on first play; Stop/replay creates a cold one.
    ready.send(Ok(())).map_err(|_| "render startup caller disconnected")?;
    log::info!("[player:video] render thread up ({width}x{height}, fbo={fbo})");

    // prexu-3fxj: after the first frame is presented, post a one-shot DComp commit
    // to the main thread so the video visual starts recompositing without waiting
    // for an incidental main-thread geometry event (which may never arrive).
    let mut committed = false;
    // prexu-3fxj: mpv's render update-callback sometimes fires once with no FRAME
    // flag and then never again, so gating render on FRAME leaves the vo un-primed
    // and the video frozen on a black first frame. Force the first render
    // unconditionally to prime mpv's libmpv vo cadence.
    let mut primed = false;
    // prexu-3fxj / C4c: a DPI / monitor change emits a BURST of growing sizes
    // (e.g. 1925→…→2016 px over ~2s on a 150% display). Rebuilding the shared
    // texture + swapchain + ANGLE FBO on every intermediate size thrashes the
    // render target → black/garbage on HiDPI. Stage the latest requested size and
    // rebuild ONCE it has been stable for `RESIZE_SETTLE`, collapsing the burst to
    // a single rebuild at the final size.
    const RESIZE_SETTLE: Duration = Duration::from_millis(120);
    let mut pending_resize: Option<(u32, u32)> = None;
    let mut pending_since = Instant::now();
    // Rate-limited counters distinguish missing mpv frames from successful
    // submissions that still appear black in a composed-screen capture.
    let mut diagnostic_since = Instant::now();
    let (mut wakes, mut timeouts, mut frames, mut rendered, mut presented) = (0u64, 0u64, 0u64, 0u64, 0u64);
    let mut present_failures = 0u64;
    let mut pixel_probe = pixel_probe::PixelProbe::from_env();

    loop {
        let verdict = signal.wait();
        match verdict {
            WaitVerdict::Frame => wakes += 1,
            WaitVerdict::Timeout => timeouts += 1,
            WaitVerdict::Stop => {}
        }
        if diagnostic_since.elapsed() >= Duration::from_secs(5) || verdict == WaitVerdict::Stop {
            log::debug!(
                "[player:video] progress wakes={wakes} timeouts={timeouts} frames={frames} rendered={rendered} presented={presented} present_failures={present_failures} size={cur_w}x{cur_h}"
            );
            diagnostic_since = Instant::now();
        }
        match verdict {
            WaitVerdict::Stop => break,
            WaitVerdict::Timeout => {
                // A resize that settled during an mpv-idle gap still needs to apply;
                // otherwise nothing to do until the next wake.
                if pending_resize.is_none() {
                    continue;
                }
            }
            WaitVerdict::Frame => {}
        }

        // Force a render on the first pass (prime) and after a resize so the
        // resized swapchain shows the current frame even if mpv has none queued.
        let mut force_render = !primed;
        primed = true;
        // Stage the latest requested size; defer the rebuild until it settles.
        if let Some((nw, nh)) = signal.take_resize() {
            if nw > 0 && nh > 0 && (nw, nh) != (cur_w, cur_h) {
                pending_resize = Some((nw, nh));
                pending_since = Instant::now();
            }
        }
        if let Some((nw, nh)) = pending_resize {
            if pending_since.elapsed() >= RESIZE_SETTLE {
                match resize_surfaces(&device, &swapchain, &mut gl, nw, nh) {
                    Ok((tex, new_fbo)) => {
                        shared_tex = tex;
                        fbo = new_fbo;
                        cur_w = nw;
                        cur_h = nh;
                        force_render = true;
                        log::debug!("[player:video] resized surfaces to {nw}x{nh} (settled, fbo={fbo})");
                        // prexu-bgjd: tell the main thread the swapchain now
                        // matches the inset so the stretch transform set during
                        // the grow collapses back to 1:1 (crisp).
                        let app = app.clone();
                        let _ = app.run_on_main_thread(move || {
                            crate::player::composition_host::set_video_size(nw, nh)
                        });
                    }
                    Err(e) => log::error!("[player:video] resize to {nw}x{nh} failed: {e}"),
                }
                pending_resize = None;
            }
        }

        let flags = match render.update() {
            Ok(f) => f,
            Err(e) => {
                log::warn!("[player:video] render update failed: {e:?}");
                continue;
            }
        };
        let have_frame = flags & libmpv2_sys::mpv_render_update_flag_MPV_RENDER_UPDATE_FRAME != 0;
        // Select the one-shot readback before rendering so queued-frame metadata
        // refers to the same submission. No normal mpv client calls here.
        let sample_pixels = (have_frame || force_render)
            && pixel_probe.as_mut().is_some_and(|probe| probe.due());
        if pixel_probe.as_mut().is_some_and(|probe| probe.queue_due()) {
            match render.next_frame_info() {
                Ok(info) => log::info!(
                    "[player:video] queued frame next_render={} update_flags={flags} flags={} target_time_raw={} pixel_sample={sample_pixels}",
                    rendered + 1, info.flags, info.target_time
                ),
                Err(error) => log::warn!("[player:video] queued frame query failed: {error:?}"),
            }
        }
        if have_frame {
            frames += 1;
        }
        if !have_frame && !force_render {
            continue;
        }
        if let Err(e) = render.render::<()>(fbo, cur_w as i32, cur_h as i32, RENDER_FLIP) {
            log::warn!("[player:video] render failed: {e:?}");
            continue;
        }
        rendered += 1;
        gl.finish();
        match unsafe { swapchain.GetBuffer::<ID3D11Texture2D>(0) } {
            Ok(back) => {
                unsafe { ctx.CopyResource(&back, &shared_tex) };
                wait_for_copy(&ctx, &copy_fence)?;
                if let Some(probe) = pixel_probe.as_mut() {
                    if sample_pixels {
                        probe.sample(&device, &ctx, &shared_tex, &back, fbo, cur_w, cur_h, rendered);
                    }
                }
                match unsafe { swapchain.Present(1, Default::default()) }.ok() {
                    Ok(()) => presented += 1,
                    Err(error) => {
                        present_failures += 1;
                        if present_failures == 1 {
                            log::warn!("[player:video] Present failed: {error:?}");
                        }
                    }
                }
                if !committed {
                    committed = true;
                    let app = app.clone();
                    let _ = app.run_on_main_thread(crate::player::composition_host::commit);
                }
            }
            Err(e) => log::warn!("[player:video] swapchain GetBuffer failed: {e:?}"),
        }
    }

    // Free the mpv render context HERE, before we drop our `Arc<Mpv>` clone, so
    // mpv_render_context_free runs before any mpv_terminate_destroy.
    log::info!("[player:video] render thread stopping; freeing RenderContext");
    drop(render);
    Ok(())
}

/// Rebuild the render surfaces at a new client size (render thread): resize the
/// swapchain buffers in place (keeps the same swapchain object the DComp video
/// visual points at, so the tree is untouched), allocate a fresh shared texture,
/// and re-import it into ANGLE as the new FBO. Returns the new (texture, fbo).
fn resize_surfaces(
    device: &ID3D11Device,
    swapchain: &IDXGISwapChain1,
    gl: &mut AngleGl,
    w: u32,
    h: u32,
) -> Result<(ID3D11Texture2D, i32), String> {
    unsafe {
        swapchain.ResizeBuffers(0, w, h, DXGI_FORMAT_UNKNOWN, DXGI_SWAP_CHAIN_FLAG(0))
    }
    .map_err(|e| format!("ResizeBuffers({w}x{h}): {e:?}"))?;

    let (tex, handle) = create_shared_texture(device, w, h)
        .map_err(|e| format!("recreate shared texture: {e:?}"))?;
    let fbo = gl.import_share_handle_as_fbo(handle.0, w as i32, h as i32)?;
    Ok((tex, fbo))
}

/// Complete the shared-texture read before the producer can overwrite it.
/// A successful GetData call can still mean S_FALSE, so inspect the BOOL payload
/// rather than treating every Ok as completion.
fn wait_for_copy(ctx: &ID3D11DeviceContext, query: &ID3D11Query) -> Result<(), String> {
    unsafe { ctx.End(query) };
    unsafe { ctx.Flush() };
    let started = Instant::now();
    loop {
        let mut complete = BOOL::from(false);
        unsafe {
            ctx.GetData(
                query,
                Some((&mut complete as *mut BOOL).cast()),
                std::mem::size_of::<BOOL>() as u32,
                0,
            )
        }
        .map_err(|e| format!("GetData(copy fence): {e:?}"))?;
        if complete.as_bool() {
            return Ok(());
        }
        if started.elapsed() >= Duration::from_secs(5) {
            return Err("consumer copy fence timed out after 5 seconds".into());
        }
        std::thread::sleep(Duration::from_millis(1));
    }
}
