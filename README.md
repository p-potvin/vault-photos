# Vault Photos

Windows Electron photo library and editor, migrated from Vault Explorer's Photos section.

## Run

Initialize the theme submodule, install dependencies, and start the app:

```powershell
git submodule update --init
npm install
npm start
```

Vault Photos reads the photo library from vault-raggae's raggae-read (`http://127.0.0.1:8754`, the catalog read directly) and falls back to the gateway at `http://127.0.0.1:8750` when raggae-read is down or lacks a route, leaving raggae-read alone for a minute after a miss. Set `RAGGAE_URL` before launch to use another loopback or tailnet gateway, and `RAGGAE_READ_URL` for another raggae-read (`off` skips it). Writes, recognition and image conversion always go to the gateway. Identity data and face recognition remain on the gateway; recognition is requested only when the user selects it. The gateway must have the chosen gallery enabled for `/v1/faces/who`.

The gateway defaults its live-recognition gallery list to `celebrities`; an operator must configure `RAGGAE_FACES_GALLERIES` and restart the gateway to enable other galleries such as `amd`. Vault Photos reports gateway errors rather than silently switching galleries.

Choose photo folders in the app. **Content (SFW / NSFW)** in the header works like vault-raggae's catalog app and starts in SFW, with nothing to set up: SFW shows only pictures that `vw tag-images` tagged safe in their JSON sidecar (vault-raggae reads the sidecars and answers `sfw=1`; the offline scan reads them itself), and the People and Performers galleries are not offered. A picture not tagged yet stays hidden in SFW until the daily Photos Tag job reaches it. **Filters** (camera, lens, location, from / to month) narrow the library and timeline through `/v1/photos/facets` and the library's EXIF filters; the viewer's **Info** panel (I) shows the date and where it came from, camera, lens, ISO, aperture, shutter, focal length, size, place and people. When the gateway is unavailable, the library scans local folders using file dates; People requires the gateway. Settings, albums, favorites, language, and viewer/editor indicator sizes are stored in the application's user-data directory. Delete uses vault-raggae's local media operations when available so related files and the index follow; otherwise it moves only the selected file to the Recycle Bin and warns.

The editor saves a new PNG next to the original. Denoise and edge detection require ImageMagick on `PATH`; super-resolution requires the Vault Commander Real-ESRGAN executable and models, or `VW_CLI` pointing to its `cli` directory. Enhancement output is written to the source folder's `.enhanced` directory.

```powershell
npm test
npm run dist
```

The test suite uses a local mock gateway and a temporary Electron profile. The shared Redesign CSS references online fonts, but the app's content-security policy blocks external stylesheets; installed fonts and system fallbacks are used instead.
