# Linux hardware decode acceptance

Measured 2026-12-02 using the real extracted AppImage built from
`a242b766f7d864c1dd529ee6f36e827c31d1b637`, candidate workflow
[46901619587](https://github.com/nwilliams22/prexu/actions/runs/46901619587).
AppImage SHA-256:
`c40c52096b3ec43484c45e42ce38601a19af062472a5ccba94d7cf7d98cb49d0`.
This is candidate acceptance, not a published-release claim.

## Mode decision

Retain `hwdec=auto-safe`. With the bundled NVDEC support it selects `nvdec`
on the measured NVIDIA driver and preserves software fallback when hardware
decoding is unavailable. No vendor-specific mode override was needed.
The [bundle guide](linux-bundles.md) records the pinned media build; the host
must supply its GPU driver. These results apply to the AppImage's libraries,
not the rpm/deb's independently supplied distro libmpv.

## Measured matrix

Both environments used the application's Plex PIN sign-in and the dedicated QA
server's Movies fixtures through the normal UI. Both streams were direct play.
Visible-frame times below are burned into the fixtures and read from paired
screenshots, not inferred from a progress bar.

| Environment | Fixture | App `hwdec-current` | Visible frames | Result |
| --- | --- | --- | --- | --- |
| RTX 5090, NVIDIA 620.70.06, Nobara hidden KWin | AV1 10-bit, ratingKey 11 | `nvdec` | 1.792 → 16.583 s | Hardware decode and rendering pass |
| Same NVIDIA session | HEVC Main 10, ratingKey 15 | `nvdec` | 3.083 → 7.292 s | Hardware decode and rendering pass |
| Ubuntu 24.04, Xvfb, Mesa 25.2.8 llvmpipe (LLVM 20.1.2) | AV1 10-bit, ratingKey 11 | `no` | 1.958 → 7.083 s | Software fallback and rendering pass |
| Same software session | HEVC Main 10, ratingKey 15 | `no` | 2.458 → 7.917 s | Software fallback and rendering pass |
| Intel VAAPI | HEVC Main 10 / AV1 | Not measured | Not tested | No acceptance claim |
| AMD VAAPI | HEVC Main 10 / AV1 | Not measured | Not tested | No acceptance claim |

HEVC ratingKey 15 is the QA MP4 HEVC10 AAC fixture: server metadata confirms
`profile=main 10`, `bitDepth=10`, 640×360. AV1 is the QA AV1 10-bit fixture.
The NVIDIA session's `eglinfo` reports `NVIDIA GeForce RTX 5090/PCIe/SSE2`.
Software testing explicitly set `LIBGL_ALWAYS_SOFTWARE=1`; a GTK GL context
on the same Xvfb display reports llvmpipe. The server's Intel A380 was not used.

## Limits and evidence

The hidden NVIDIA desktop was 1920×1080, with the app window at 1280×800.
This does not verify the owner's physical 4K monitors, normal desktop session,
HDR, display transitions, sustained high-bitrate playback, or other GPU/driver
versions. Audio services and sockets were masked on the NVIDIA test account;
no audible-output claim is made. Audio output is **not verified**.

Intel/AMD VAAPI requires a compatible host VA driver and a separate real-app
run that records a non-`no` `hwdec-current`, renderer, and advancing visible
frames for each codec. Build-time VAAPI support alone is not acceptance.

Sanitized application logs, renderer output, metadata and paired screenshots
are retained on the hardware-decode acceptance issue. Prior candidates without
NVDEC support failed hardware acceptance; those earlier failures do not describe
this candidate. All remote app/compositor processes and task artifacts were
removed after capture; the local software session was stopped too.
