'use strict';

const { createHash } = require('node:crypto');

/**
 * The editor's side of the system clipboard. `read()` says `{ own: true }` while the clipboard still holds the
 * picture written last, so the editor can paste its own copy, which knows its place on the canvas.
 * Without a `clipboard` the pictures stay in memory.
 */
function createEditorClipboard({ clipboard = null, nativeImage = null } = {}) {
    if (!clipboard) {
        let held = null;
        clipboard = { writeImage: image => { held = image; }, readImage: () => held || nativeImage.createEmpty() };
    }
    const fingerprint = image => createHash('sha256').update(image.toBitmap()).digest('hex');
    let written = null;

    return {
        write(png) {
            const image = nativeImage.createFromBuffer(Buffer.from(png));
            if (image.isEmpty()) throw new Error('Not a picture');
            clipboard.writeImage(image);
            written = fingerprint(clipboard.readImage()); // what comes back can differ from what went in
        },
        read() {
            const image = clipboard.readImage();
            if (image.isEmpty()) return null;
            return fingerprint(image) === written ? { own: true } : { own: false, png: image.toPNG() };
        },
    };
}

module.exports = { createEditorClipboard };
