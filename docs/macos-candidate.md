# macOS test installer

The manual **macOS candidate** workflow now calls the same bundled-media job
as the **Release** workflow. It produces an Apple Silicon DMG with LGPL-mode
libmpv and its dependencies inside the app; Homebrew is no longer a runtime
prerequisite. There is no universal or Intel build.

Use [macOS bundles](macos-bundles.md) for artifact names, source provenance,
build reproduction and verification. Follow [first launch](code-signing.md#macos-first-launch)
for a downloaded copy. The app is ad-hoc signed and NOT notarized. A manual run
does not create a tag, publish a release or generate updater artifacts.

Earlier candidates weak-linked an external Homebrew libmpv and established only
HTML5 launch without that library. Those historical artifacts are not portable
native-player distribution evidence. New acceptance must use the bundled DMG
from its recorded workflow commit and the QA Plex server.
