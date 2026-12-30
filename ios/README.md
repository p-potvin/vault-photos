# Vault Photos for iPhone

A SwiftUI app for iOS 26 (Liquid Glass) beside the desktop one: this iPhone's or iPad's own photos, and an editor with
layers. **Settings > Show the PC's library** (off at first) adds the desktop's library, people, places and search; the
gateway gives them only to its owner's devices (tailnet names in `clopeux-*`), others get 403. Models too heavy for a phone run in the Vision service on the PC.

## Setting up

1. **Gateway**, only for the PC's library: `http://100.71.101.21:8750` (vault-raggae), reached over Tailscale. It is the default in Settings.
2. **Vision**: `http://100.71.101.21:7717`, also the default (Vision 0.3.0 or later). The runnable "Vision Server" on the
   PC keeps it running, and your tailnet's access rules must let the phone reach port 7717. Other devices can only send
   pictures: it refuses paths of files on the PC. Vision has no login, so every device those rules let through can use
   it. Don't use `tailscale serve` for it: requests would then look like the PC's own.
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

## Saving

A project saves itself four seconds after a change and when the editor closes (**Settings > Save projects automatically**).
The first change to a photo makes a project in Collections > Projects; the photo itself is never changed. The button beside
Close saves at once and shows a check mark when all is saved. With the setting off, closing with unsaved changes asks
first, and a copy is still kept in case the app ends. A desktop project with effects the phone can't show is saved as a
copy, so the original keeps them.

## Limits

- Pictures open at up to 24 megapixels, and an upscale stops at 50: more doesn't fit in a phone's memory. Upscaling merges
  the layers.
- `.vpdoc` projects go both ways between phone and desktop; layer groups are opened up. PSD keeps layers and masks, not
  adjustments. The export list shows only what the phone can write; ORA and WebP are desktop only.
- Effects follow the desktop's formulas through Core Image and may differ slightly from it. Colour work is the same.
- **AI > Describe** changes the picture by words. It needs Vision 0.5.0 (`image.edit`); with an older one the page says
  the PC has no model. An edit takes 20 to 40 s and is made at one megapixel: select a part first to keep the rest sharp.
- Vision gives no percentage here, and Stop drops the request without ending the work on the PC.
- Files on the PC can't be deleted from the phone, looked-at photos aren't sent as taste, and a Live Photo from the PC shows
  as a still.
