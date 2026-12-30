'use strict';
// The iPhone app can't be built here; these hold what a build wouldn't notice.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const app = path.join(root, 'ios', 'VaultPhotos');
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');
const swift = fs.readdirSync(app, { recursive: true }).filter(f => f.endsWith('.swift'));

test('the iOS build is started by hand only', () => {
    const dir = path.join(root, '.github', 'workflows');
    for (const name of fs.readdirSync(dir).filter(f => /xcodebuild/.test(read(dir, f)))) {
        const triggers = read(dir, name).match(/^on:\s*\n((?:[ \t]+.*\n|\s*\n)+)/m)[1].match(/^ {2}\w+/gm).map(t => t.trim());
        assert.deepEqual(triggers, ['workflow_dispatch'], name);
    }
});

/** String literals of a Swift line, with each interpolation replaced by \u0000. */
function literals(line) {
    const out = [];
    for (let i = 0; i < line.length; i++) {
        if (line.startsWith('//', i)) break;
        if (line[i] !== '"') continue;
        const before = line.slice(Math.max(0, i - 40), i);
        let text = '';
        for (i++; i < line.length && line[i] !== '"'; i++) {
            if (line[i] !== '\\') { text += line[i]; continue; }
            i++;
            if (line[i] !== '(') { text += line[i] === 'n' ? '\n' : line[i]; continue; }
            let depth = 0, quoted = false;
            for (; i < line.length; i++) {
                if (line[i] === '"') quoted = !quoted;
                if (quoted) continue;
                if (line[i] === '(') depth++;
                if (line[i] === ')' && --depth === 0) break;
            }
            text += '\u0000';
        }
        out.push({ text, before });
    }
    return out;
}

test('every sentence of the iPhone app has a French one', () => {
    const french = new Map([...read(app, 'fr.lproj', 'Localizable.strings').matchAll(/^"((?:[^"\\]|\\.)*)" = "((?:[^"\\]|\\.)*)";$/gm)].map(m => [m[1].replace(/\\(.)/g, '$1'), m[2]]));
    const marks = text => (text.match(/%(?:@|lld|lf)/g) || []).join(' ');
    for (const [key, value] of french) assert.equal(marks(value), marks(key), `placeholders of "${key}"`);
    const known = new Set([...french.keys()].map(k => k.replace(/%(?:@|lld|lf)/g, '\u0000')));

    // Not shown, or the same in every language
    const other = /verbatim: ?$|systemImage: ?$|systemName: ?$|forResource: ?$|named: ?$|Color\($|CIFilter\(name: ?$|applyingFilter\($|filter\($|importedAs: ?$|infoDictionary\?\[$/;
    const names = new Set(['ACES', 'Filmic', 'Reinhard', 'Sobel', 'Canny', 'JPEG', 'JPEG XL', 'OpenEXR', 'Photoshop', 'Vault Photos', 'VaultPhotos', 'AccentColor', 'Projects', 'Project', 'Recovery', 'ISO \u0000', 'Photo \u0000.\u0000']);
    const missing = [];
    for (const file of swift.filter(f => !f.startsWith('Core'))) {
        for (const line of read(app, file).split('\n')) {
            for (const { text, before } of literals(line)) {
                const words = text.replaceAll('\u0000', '');
                if (other.test(before) || names.has(text) || known.has(text)) continue;
                const shown = /localized: ?$/.test(before) || (/^[A-Z“\u0000]/.test(text) && /[A-Za-z]{3}/.test(words) && !/^(CI|input)[A-Z]|[.\\/]\w+$|^Share-/.test(words));
                if (shown && words.trim()) missing.push(`${file}: ${text}`);
            }
        }
    }
    // Sentences of the core, looked up when they are shown
    for (const file of swift.filter(f => f.startsWith('Core'))) {
        for (const [, text] of read(app, file).matchAll(/(?:errorDescription|message|FileNote\(text): "([^"\\]+)"/g)) if (!known.has(text.replaceAll('%@', '\u0000'))) missing.push(`${file}: ${text}`);
    }
    assert.deepEqual([...new Set(missing)], []);
});

test('names put together at run time have a French one too', () => {
    const french = read(app, 'fr.lproj', 'Localizable.strings');
    const capital = t => t[0].toUpperCase() + t.slice(1);
    const color = read(app, 'Core', 'ColorMath.swift');
    const looks = [...color.matchAll(/Look\(id: "[^"]+", name: "([^"]+)"/g)].map(m => m[1]);
    const bands = JSON.parse(color.match(/static let names = (\[[^\]]+\])/)[1]).map(capital);
    const blends = [...read(app, 'Core', 'EditorDocument.swift').match(/enum Blend[\s\S]*?var id/)[0].match(/^ +case .*$/gm).join('\n').matchAll(/(\w+) = "([^"]+)"|(?<=case |, )(\w+)(?=,|$)/gm)].map(m => capital((m[2] || m[3]).replaceAll('-', ' ')));
    const blurs = JSON.parse(read(app, 'Editor', 'AdjustPanels.swift').match(/static let blurs = (\[[^\]]+\])/)[1]).map(b => b.split('-').map(capital).join('-'));
    assert.equal(blends.length, 16);
    assert.ok(looks.length > 10);
    for (const name of [...looks, ...bands, ...blends, ...blurs]) assert.ok(french.includes(`"${name}" = `), name);
});

test("the iPhone app shows the PC's library only when asked to", () => {
    const model = read(app, 'App', 'AppModel.swift');
    assert.match(model, /var pcLibrary = false/);
    assert.match(model, /var source: PhotoRef\.Source \{ settings\.pcLibrary \? settings\.source : \.phone \}/);
    // Screens that read the PC's library open from behind the switch only
    const behind = { 'App/VaultPhotosApp.swift': ['SearchView()'], 'Library/CollectionsView.swift': ['PeopleView()', 'PlacesView()'], 'Viewer/ViewerView.swift': ['{ faces = photo }', '{ similar = photo }'] };
    for (const [file, uses] of Object.entries(behind)) for (const use of uses) {
        const text = read(app, file), at = text.indexOf(use);
        assert.ok(at > 0, use);
        assert.match(text.slice(Math.max(0, at - 260), at), /if (?:photo\.vwId != nil && )?app\.settings\.pcLibrary \{/, use);
    }
    for (const file of swift.filter(f => f !== path.join('App', 'AppModel.swift'))) assert.doesNotMatch(read(app, file).replaceAll('$app.settings.source', ''), /settings\.source/, file);
});
