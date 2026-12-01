'use strict';

const GALLERIES = new Set(['amd', 'gallery', 'celebrities', 'miniville']);
const ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

function gatewayUrl(value) {
    const url = new URL(value);
    const parts = url.hostname.split('.').map(Number);
    const isTailnet = parts.length === 4 && parts.every(Number.isInteger) &&
        parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127 &&
        parts.every(part => part >= 0 && part <= 255);
    const isTailnetV6 = url.hostname.toLowerCase().startsWith('[fd7a:115c:a1e0:');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        !(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || isTailnet || isTailnetV6) ||
        url.pathname !== '/' || url.search || url.hash) {
        throw new Error('Gateway must be a loopback or tailnet HTTP(S) origin');
    }
    return url.origin;
}

function galleryName(gallery) {
    if (!GALLERIES.has(gallery)) throw new Error('Unknown gallery');
    return gallery;
}

function identityId(id) {
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid identity ID');
    return id;
}

function photoId(id) {
    if (typeof id !== 'string' || !ID.test(id)) throw new Error('Invalid photo ID');
    return id;
}

class GatewayError extends Error {
    constructor(message, status) {
        super(message);
        this.name = 'GatewayError';
        this.status = status;
    }
}

class Gateway {
    constructor(origin, fetchImpl = globalThis.fetch) {
        this.origin = gatewayUrl(origin);
        this.fetch = fetchImpl;
    }

    async request(route, { query = {}, body, method = 'GET', contentType } = {}) {
        const url = new URL(route, this.origin);
        for (const [key, value] of Object.entries(query)) {
            if (value !== undefined && value !== null && value !== '') {
                url.searchParams.set(key, String(value));
            }
        }
        let response;
        try {
            response = await this.fetch(url, {
                method, body, redirect: 'error',
                headers: { 'x-vw-project': 'vault-photos', ...(contentType ? { 'content-type': contentType } : {}) },
                signal: AbortSignal.timeout(20000),
            });
        } catch (error) {
            throw new GatewayError(`Gateway unavailable: ${error.message}`);
        }
        if (!response.ok) {
            let detail;
            try {
                const data = await response.json();
                if (typeof data.detail === 'string') detail = data.detail;
            } catch (error) {
                if (!(error instanceof SyntaxError)) throw error;
            }
            throw new GatewayError(detail || `Gateway returned HTTP ${response.status}`, response.status);
        }
        return response.json();
    }

    library(query) { return this.request('/v1/photos/library', { query }); }
    timeline(query) { return this.request('/v1/photos/timeline', { query }); }
    photo(id) { return this.request(`/v1/photos/${photoId(id)}`); }
    mediaByPath(file) {
        if (typeof file !== 'string' || !file) throw new Error('Photo path is required');
        return this.request('/v1/media/by-path', { query: { path: file } });
    }
    galleryRoots() { return this.request('/v1/settings'); }
    identities(gallery, query) {
        return this.request('/v1/identities', { query: { ...query, gallery: galleryName(gallery) } });
    }
    personPhotos(gallery, id, query) {
        return this.request(`/v1/photos/person/${galleryName(gallery)}/${identityId(id)}`, { query });
    }
    recognize(gallery, bytes) {
        if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error('A photo is required');
        return this.request('/v1/faces/who', {
            method: 'POST', query: { gallery: galleryName(gallery) }, body: bytes,
            contentType: 'application/octet-stream',
        });
    }
    async image(file) {
        if (typeof file !== 'string' || !file) throw new Error('Photo path is required');
        const url = new URL('/v1/img', this.origin);
        url.searchParams.set('path', file);
        let response;
        try {
            response = await this.fetch(url, {
                headers: { 'x-vw-project': 'vault-photos' }, redirect: 'error', signal: AbortSignal.timeout(60000),
            });
        } catch (error) { throw new GatewayError(`Gateway unavailable: ${error.message}`); }
        if (!response.ok) throw new GatewayError(`Image conversion failed (HTTP ${response.status})`, response.status);
        const type = (response.headers.get('content-type') || '').split(';')[0];
        if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/avif'].includes(type)) {
            throw new GatewayError('Gateway returned an unsupported image type');
        }
        const chunks = [];
        let size = 0;
        if (!response.body) throw new GatewayError('Gateway returned an empty image');
        for await (const chunk of response.body) {
            size += chunk.length;
            if (size > 64 * 1024 * 1024) throw new GatewayError('Converted photo exceeds 64 MiB');
            chunks.push(Buffer.from(chunk));
        }
        return `data:${type};base64,${Buffer.concat(chunks).toString('base64')}`;
    }
    requestIdentity(gallery, id, request) {
        if (!request || !['rename', 'remove_crop', 'note'].includes(request.op)) {
            throw new Error('Invalid identity request');
        }
        return this.request(`/v1/identities/${galleryName(gallery)}/${identityId(id)}/requests`, {
            method: 'POST', contentType: 'application/json', body: JSON.stringify(request),
        });
    }
}

module.exports = { Gateway, GatewayError, gatewayUrl };
