# Code signing and native artifact verification

Audited 2026-09-20 against Tauri configuration, `build.rs`, the release workflow,
and `src-tauri/src/player/angle_loader.rs`. This records repository behavior;
it does not certify an externally downloaded installer or certificate policy.

## Configured behavior

- The repository does not configure Windows installer/application Authenticode
  signing (`certificateThumbprint` / `signCommand`). Do not infer that an
  externally produced artifact is signed from updater support.
- The release workflow supplies `TAURI_SIGNING_PRIVATE_KEY` for Tauri updater
  artifact signatures. These are separate from Windows Authenticode signing.
- Windows libmpv downloads are SHA-256 checked against the workflow pin.
- ANGLE DLLs (`libEGL.dll`, `libGLESv2.dll`) are downloaded/staged separately;
  the application verifies pinned SHA-256 hashes and Authenticode signatures
  before loading them. Headless Windows CI uses stubs and skips the two real
  artifact-integrity tests.
- Windows release builds require an explicit `MPV_SOURCE`; the debug-only
  `C:\libmpv` convenience fallback is disabled for release builds.
- macOS arm64 bundles use ad-hoc signing for the media dylibs and app.
  No Developer ID signing or notarization is configured or planned.

## Future signing work

Adding application/installer signing requires a selected signing service or
certificate, CI credential provisioning, and verification of the resulting
artifacts. This repo has not implemented that workflow. Reassess provider
requirements when that work starts; old price estimates and promises of instant
SmartScreen reputation are not maintained guidance.

Do not re-sign or substitute pinned third-party DLLs without reviewing their
hash/signature checks and updating provenance deliberately. Signing the app is
separate from verifying dependencies and does not replace vulnerability scanning.
See [Windows binary setup](../src-tauri/bin/README.md).

## macOS first launch

Prexu for Apple Silicon is **ad-hoc signed and NOT notarized**. There is no
Apple Developer ID certificate. An ad-hoc signature checks bundle integrity;
it does not establish an Apple-verified publisher. Download only the intended
Prexu artifact and verify its published SHA-256 before overriding a warning.

### Primary procedure: Terminal

1. Open the downloaded DMG and drag Prexu to Applications. Eject the image.
2. For the verified download, open Terminal and run:

   ```sh
   xattr -dr com.apple.quarantine /Applications/Prexu.app
   open /Applications/Prexu.app
   ```

The `xattr` command removes quarantine recursively only from the installed
`/Applications/Prexu.app` bundle. It does not disable Gatekeeper for all
applications or add Developer ID signing or notarization.

### Fallback: Open Anyway

This fallback is documented but not verified in the current acceptance run.

If you cannot use the terminal procedure, try to open Prexu from Applications.
If macOS blocks it, open **System Settings > Privacy & Security**, scroll to
the security message for Prexu and select **Open Anyway**. Confirm **Open**
and authenticate if macOS asks. This permits that app; do not disable
Gatekeeper for all applications.

Removing quarantine skips the first-launch warning; do not use it as evidence
that the Open Anyway flow was tested. No Homebrew installation is needed for
the bundled player. See [macOS bundles](macos-bundles.md) for source provenance,
library replacement, verification evidence and acceptance limits.
