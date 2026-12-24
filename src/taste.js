'use strict';

// A small taste profile for vault-raggae's shared store (`vault-photos/default`, Taste Profile template v1): favourites,
// photos looked at, hidden photos. Only photos of the album that are tagged safe count, and only what follows leaves the
// app: the photo's catalog id, its year, and a few plain words about its framing. Never a path, a name, a place, a face or
// the tagger's other tags. Sent over loopback only.

const fs = require('node:fs/promises');
const path = require('node:path');
const { sidecarOf, nsfwOf } = require('./sfw');

const HALF_LIFE_DAYS = 180;
const MAX_VIEWED = 5000;
const FAVORITE = 3;
/** The tagger's tags that may be shared, as the word they become. */
const WORDS = { '1_person': 'portrait', multiple_people: 'group photo', large_text: 'text' };

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const isLoopback = origin => { try { return LOOPBACK.has(new URL(origin).hostname); } catch { return false; } };

/** Inside the real album (the only folder the catalog searches by content)? */
const inAlbum = file => String(file).split(/[\\/]/).slice(0, -1).some(part => part.toLowerCase() === 'icloud photos');

/** One more look at a photo; the oldest are dropped past MAX_VIEWED. */
function addView(views, { path: file, vw_id: id, taken }, now = Date.now()) {
    const old = views[file];
    views[file] = { n: (old?.n || 0) + 1, last: now, id: id || old?.id || null, year: String(taken || old?.year || '').slice(0, 4) };
    const keys = Object.keys(views);
    if (keys.length > MAX_VIEWED) {
        keys.sort((a, b) => views[a].last - views[b].last).slice(0, keys.length - MAX_VIEWED).forEach(k => delete views[k]);
    }
    return views;
}

/** The words of a photo tagged safe; null when it is not (or not tagged yet, or gone): it then counts for nothing. */
async function wordsOf(file) {
    const sidecar = await sidecarOf(file);
    if (!sidecar) return null;
    try {
        const image = JSON.parse(await fs.readFile(sidecar, 'utf8'))?.image;
        if (nsfwOf(image) !== 0) return null;
        return [...new Set((image.tags || []).map(tag => Object.hasOwn(WORDS, tag) ? WORDS[tag] : null).filter(Boolean))];
    } catch { return null; }
}

async function build({ views = {}, favorites = [], hidden = [] }, { now = Date.now(), words = wordsOf } = {}) {
    const items = {}, liked = {}, years = {}, seen = {}, refused = {};
    const counts = { items: 0, plays: 0, favorites: 0, not_for_me: 0 };
    const hiddenSet = new Set(hidden), favoriteSet = new Set(favorites);
    for (const file of new Set([...Object.keys(views), ...favorites, ...hidden])) {
        if (!inAlbum(file)) continue;
        const list = await words(file);
        if (!list) continue;
        const view = views[file];
        counts.items++;
        counts.plays += view?.n || 0;
        for (const word of list) seen[word] = (seen[word] || 0) + 1;
        if (hiddenSet.has(file)) {
            counts.not_for_me++;
            if (view?.id) items[view.id] = -1;
            for (const word of list) refused[word] = (refused[word] || 0) + 1;
            continue;
        }
        const decay = view ? 0.5 ** ((now - view.last) / 86400000 / HALF_LIFE_DAYS) : 0;
        let weight = view ? Math.log2(1 + view.n) * decay : 0;
        if (favoriteSet.has(file)) { weight += FAVORITE; counts.favorites++; }
        if (view?.id) items[view.id] = Number(weight.toFixed(4));
        for (const word of list) liked[word] = (liked[word] || 0) + weight;
        if (/^\d{4}$/.test(view?.year || '')) years[view.year] = (years[view.year] || 0) + weight;
    }
    const round = table => Object.fromEntries(Object.entries(table).map(([k, v]) => [k, Number(v.toFixed(4))]));
    const anti = {};
    for (const [word, n] of Object.entries(refused)) {
        const inferred = n / (seen[word] + 5);              // a few hidden photos say little
        anti[word] = { score: Number((0.4 * inferred).toFixed(4)), inferred: Number(inferred.toFixed(4)), explicit: 0,
            exposure: seen[word], watched: seen[word] - n };
    }
    return {
        template_version: '1', app: 'vault-photos', profile: 'default', built_at: new Date(now).toISOString(),
        params: { half_life_days: HALF_LIFE_DAYS }, counts, items, clusters: [],
        // when a photo was taken is not a taste for that decade's films: `photo_year`, not the shared `decade`
        affinity: { keyword: round(liked), photo_year: round(years) },
        anti_taste: { keyword: anti }, hard_filters: [], moments: {}, rhythm: {},
    };
}

/** The views, kept in the profile folder, and the sending. */
class Taste {
    constructor({ dir, gateway, settings, delay = 5 * 60 * 1000 }) {
        Object.assign(this, { file: path.join(dir, 'views.json'), gateway, settings, delay, timer: null, views: null, queue: Promise.resolve() });
    }

    async load() {
        if (this.views) return this.views;
        let views = {};
        try { views = JSON.parse(await fs.readFile(this.file, 'utf8')); } catch { /* none yet, or unreadable: start again */ }
        this.views ||= views && typeof views === 'object' && !Array.isArray(views) ? views : {};
        return this.views;
    }

    async viewed(photo) {
        if (!photo || typeof photo.path !== 'string' || !photo.path) return;
        addView(await this.load(), photo);
        this.queue = this.queue.then(async () => {
            await fs.mkdir(path.dirname(this.file), { recursive: true });
            await fs.writeFile(`${this.file}.tmp`, JSON.stringify(this.views), 'utf8');
            await fs.rename(`${this.file}.tmp`, this.file);
        }).catch(error => console.error('Views not saved:', error.message));
        await this.queue;
        this.later();
    }

    /** One send a while after the last change. */
    later() {
        if (!isLoopback(this.gateway.origin)) return;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.send().catch(error => console.error('Taste not sent:', error.message)), this.delay);
        this.timer.unref?.();
    }

    async send() {
        if (!isLoopback(this.gateway.origin)) return null;
        const settings = await this.settings();
        const profile = await build({ views: await this.load(), favorites: settings.favorites || [], hidden: settings.hiddenPhotos || [] });
        if (!profile.counts.items) return null;
        const answer = await this.gateway.putTaste(profile);
        if (answer?.group && answer.group !== 'general') console.error(`Taste stored in the group "${answer.group}"`);
        return answer;
    }
}

module.exports = { Taste, addView, build, inAlbum, isLoopback, wordsOf };
