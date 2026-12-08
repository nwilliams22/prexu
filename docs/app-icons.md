# App icons

The Prexu logo (the "Watch Together" mark: a screen with two viewers) lives as SVG in
[`assets/brand/`](../assets/brand/):

| File | Use |
| --- | --- |
| `prexu-logo.svg` | Master: full-bleed 1024×1024 tile with the mark. Source of every bundle icon. |
| `prexu-logo-16.svg` | Pixel-fitted 16 px variant. Used for every 16 px slot instead of a downscale. |
| `prexu-logo-mark.svg` | The mark alone on transparency, for in-app use on dark UI. |

Every file in `src-tauri/icons/` is generated. Do not edit them by hand; change the SVGs and run:

```bash
scripts/generate-icons.sh
```

It renders the master to a 1024 px PNG, runs `tauri icon` on it (`.ico`, `.icns`, `icon.png`,
32/64/128/128@2x PNGs, Windows Store `Square*Logo.png`/`StoreLogo.png`), adds the Linux hicolor
sizes 24/48/256/512, and takes the 16 px PNG and the 16 px `icon.ico` entry from the pixel-fitted
SVG. Tauri's Android/iOS output is discarded.

`icon.icns` alone comes from a macOS variant that the script builds from the master at run time
(no extra SVG to keep in sync): the tile on Apple's Big Sur 1024 px icon grid — scaled into an
824×824 rounded rectangle with a 185 px corner radius, centred, with a 100 px transparent margin
and a soft drop shadow — so the Dock shows Prexu at the same shape and size as system apps. The
Linux and Windows icons keep the full-bleed tile. It needs `npm ci` and `python3` (assembles `icon.ico`).

`bundle.icon` in `src-tauri/tauri.conf.json` lists every hicolor PNG (16, 24, 32, 48, 64, 128,
256, 512 plus 128@2x), so the RPM and AppImage install `usr/share/icons/hicolor/<size>/apps/prexu.png`
for each, which `Prexu.desktop` (`Icon=prexu`) resolves. The first PNG in that list (512 px) is also
the default window icon on Linux; Windows uses `icon.ico` and macOS `icon.icns`.
