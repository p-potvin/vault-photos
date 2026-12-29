# Vault Photos for iPhone

A SwiftUI app for iOS 26 (Liquid Glass) beside the desktop one: the same library, people, places and search, and an editor
with layers. Models too heavy for a phone run in the Vision service on the PC.

## Setting up

1. **Gateway**: `http://100.71.101.21:8750` (vault-raggae), reached over Tailscale. It is the default in Settings.
2. **Vision**: it listens on the PC itself only. To let the phone reach it, run this once on the PC, with Vision running:
   `tailscale serve --tcp=7717 tcp://localhost:7718`
   Mind the two numbers: 7718 is Vision's door for other devices (Vision 0.2.0 or later). It takes pictures only, and
   refuses paths of files on the PC. Vision has no login, so every device your tailnet's access rules let through can
   use it. If you shared `localhost:7717` before, the command above replaces it. `tailscale serve status` shows what is shared.
3. **Settings > Save and check** tries both. Another address needs its own exception in `VaultPhotos/Info.plist`
   (`NSAppTransportSecurity`) unless it answers over https.

Favourites, hidden photos and albums live on the phone. Settings can import the desktop's from its `settings.json`.

## Building

Run **Build Unsigned iOS App** by hand from the Actions tab; nothing else starts it. The IPA is unsigned: install it with
Sideloadly. On a Mac: `brew install xcodegen && cd ios && xcodegen generate`.

`VaultPhotos/Core` has no Apple interface in it, so it also builds and tests with plain Swift on Linux: `cd ios && cp
../renderer/world-110m.js Tests/ && swift test`. GitHub does that on every pull request that touches `ios`, and checks the
syntax of the rest. The words are English
in the code and French in `fr.lproj`; `npm test` checks that none is missing.

## What runs where

| On the PC (Vision) | On the iPhone | On the iPhone only when the PC doesn't answer |
| --- | --- | --- |
| Remove background (BiRefNet lite), select an object by tap, box or words, list of objects, hair edges | Layers, masks, 16 blend modes, adjustments, curves, LUTs, looks, effects | Subject and object outline (Apple's) |
| Remove and fill, hair fix, portrait retouch, face restoration | Heal, clone, red eye, dodge and burn, liquify brushes, wand, lasso, colour range, Select and Mask | Healing instead of fill |
| Upscale, enhance detail, denoise, lens blur | Text, shapes, pen, crop, reading the text in a picture | Plain enlarging, sharpening, noise reduction |

The app says so each time it used its own stand-in. A picture sent to Vision is a JPEG; Vision keeps its results as files in
its work folder on the PC.

## Limits

- Pictures open at up to 24 megapixels, and an upscale stops at 50: more doesn't fit in a phone's memory. Upscaling merges
  the layers.
- `.vpdoc` projects go both ways between phone and desktop; layer groups are opened up. PSD keeps layers and masks, not
  adjustments. The export list shows only what the phone can write; ORA and WebP are desktop only.
- Effects follow the desktop's formulas through Core Image and may differ slightly from it. Colour work is the same.
- Vision gives no percentage here, and Stop drops the request without ending the work on the PC.
- Files on the PC can't be deleted from the phone, looked-at photos aren't sent as taste, and a Live Photo from the PC shows
  as a still.
