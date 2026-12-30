'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { gatewayUrl } = require('../gateway');

const execFileAsync = promisify(execFile);

const DEFAULT_VISION_URL = 'http://127.0.0.1:7717';
const DEFAULT_UPSCALE_URL = 'http://127.0.0.1:7711';
const DEFAULT_CONDUCTOR_URL = 'http://127.0.0.1:7700';
const DEFAULT_BG_REMOVE_MODEL = 'birefnet-lite';
const DEFAULT_DETECT_MODEL = 'yolo11m-seg';
const DEFAULT_DEPTH_MODEL = 'depth-anything-v2-small';

const SHARED_UPSCALE_OPS = new Set(['upscale.image', 'background.remove', 'face.restore']);

function isConnectionError(err) {
    if (!err) return false;
    const code = err.code || err.cause?.code || '';
    if (['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ECONNRESET', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) {
        return true;
    }
    const msg = String(err.message || '');
    return err.name === 'AbortError' || /fetch failed|ECONNREFUSED|ENOTFOUND|is offline/i.test(msg);
}

function parseDataUrlPng(dataUrl) {
    const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(String(dataUrl || ''));
    if (!match) return null;
    const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    return { ext, buffer: Buffer.from(match[2], 'base64') };
}

async function fileToDataUrl(filePath) {
    const buf = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const mime = ext === '.jpg' || ext === '.jpeg'
        ? 'image/jpeg'
        : ext === '.webp'
            ? 'image/webp'
            : 'image/png';
    return `data:${mime};base64,${buf.toString('base64')}`;
}

/**
 * Parse a Server-Sent Events (`text/event-stream`) Web ReadableStream from `conductor_service.py`.
 */
async function consumeSseJobStream(response, callbacks = {}) {
    if (!response.body) throw new Error('Empty SSE stream');
    const decoder = new TextDecoder();
    let buffer = '';
    let currentEvent = 'message';
    let dataLines = [];
    let finalOutputs = null;

    const flushFrame = () => {
        if (!dataLines.length) {
            currentEvent = 'message';
            return;
        }
        const raw = dataLines.join('\n');
        dataLines = [];
        const ev = currentEvent;
        currentEvent = 'message';

        let parsed;
        try {
            parsed = JSON.parse(raw);
        } catch {
            parsed = { message: raw };
        }

        if (ev === 'progress') {
            callbacks.onProgress?.(parsed);
        } else if (ev === 'artifact') {
            callbacks.onArtifact?.(parsed);
        } else if (ev === 'log') {
            callbacks.onLog?.(parsed);
        } else if (ev === 'done') {
            finalOutputs = parsed.outputs || parsed;
        } else if (ev === 'cancelled') {
            const err = new Error(parsed.message || 'AI job cancelled');
            err.cancelled = true;
            throw err;
        } else if (ev === 'error') {
            throw new Error(parsed.message || 'AI job failed');
        }
    };

    for await (const chunk of response.body) {
        buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
        let nlIdx;
        while ((nlIdx = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, nlIdx).replace(/\r$/, '');
            buffer = buffer.slice(nlIdx + 1);
            if (line === '') {
                flushFrame();
            } else if (line.startsWith(':')) {
                // Keep-alive comment
            } else if (line.startsWith('event:')) {
                currentEvent = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trim());
            }
        }
    }
    if (dataLines.length) flushFrame();
    return finalOutputs || {};
}

class AiBridge {
    constructor(opts = {}) {
        this.visionOrigin = gatewayUrl(opts.visionUrl || process.env.VW_VISION_URL || DEFAULT_VISION_URL);
        this.upscaleOrigin = gatewayUrl(opts.upscaleUrl || process.env.VW_UPSCALE_URL || DEFAULT_UPSCALE_URL);
        this.conductorOrigin = gatewayUrl(opts.conductorUrl || process.env.VW_CONDUCTOR_URL || DEFAULT_CONDUCTOR_URL);
        this.fetch = opts.fetchImpl || globalThis.fetch;
        this.stagingRoot = opts.stagingRoot || path.join(os.tmpdir(), 'vault-photos-ai');
        this.activeJobs = new Map(); // job id the editor knows -> { origin, jobId }
        this.embeddingCache = new Map(); // sha256 -> embedding_id / session
        this.resultCache = new Map(); // key -> response
        this.maxCacheEntries = 16;
    }

    async _jsonFetch(origin, route, opts = {}) {
        const timeoutMs = opts.timeoutMs ?? 15000;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const res = await this.fetch(new URL(route, origin), {
                method: opts.method || 'GET',
                headers: opts.body ? { 'content-type': 'application/json', ...(opts.headers || {}) } : opts.headers,
                body: opts.body ? JSON.stringify(opts.body) : undefined,
                redirect: 'error',
                signal: controller.signal,
            });
            if (!res.ok) {
                let msg = `HTTP ${res.status}`;
                try {
                    const errBody = await res.json();
                    msg = errBody.detail || errBody.error || errBody.message || msg;
                } catch { /* non-JSON error */ }
                const err = new Error(msg);
                err.status = res.status;
                throw err;
            }
            return await res.json();
        } finally {
            clearTimeout(timer);
        }
    }

    async _probeManifest(origin, timeoutMs = 1500) {
        try {
            return await this._jsonFetch(origin, '/manifest', { timeoutMs });
        } catch {
            try {
                return await this._jsonFetch(origin, '/health', { timeoutMs });
            } catch {
                return null;
            }
        }
    }

    async status() {
        const [vision, upscale, conductor] = await Promise.all([
            this._probeManifest(this.visionOrigin),
            this._probeManifest(this.upscaleOrigin),
            this._probeManifest(this.conductorOrigin),
        ]);
        return {
            vision: !!vision,
            upscale: !!upscale,
            conductor: !!conductor,
            visionManifest: vision,
            upscaleManifest: upscale,
        };
    }

    async listModels() {
        const catalog = { operations: [], models: {} };
        try {
            const modelsRes = await this._jsonFetch(this.visionOrigin, '/models', { timeoutMs: 2500 });
            if (modelsRes && typeof modelsRes === 'object') {
                catalog.models = modelsRes.models || modelsRes;
            }
        } catch { /* optional route */ }

        const [visionManifest, upscaleManifest] = await Promise.all([
            this._probeManifest(this.visionOrigin, 2500),
            this._probeManifest(this.upscaleOrigin, 2500),
        ]);
        if (visionManifest?.operations) catalog.operations.push(...visionManifest.operations);
        if (upscaleManifest?.operations) {
            for (const op of upscaleManifest.operations) {
                if (!catalog.operations.some(existing => existing.id === op.id)) {
                    catalog.operations.push(op);
                }
            }
        }
        return catalog;
    }

    /** `publicId` is the id the editor knows the job by, when a fallback runs it under another one. */
    async _runServiceJob(origin, op, serviceInputs, workdir, jobId, onProgress, publicId = jobId) {
        await this._jsonFetch(origin, '/run', {
            method: 'POST',
            timeoutMs: 15000,
            body: {
                job_id: jobId,
                op,
                inputs: serviceInputs,
                workdir,
            },
        });
        this.activeJobs.set(publicId, { origin, jobId });
        try {
            const sseRes = await this.fetch(new URL(`/jobs/${encodeURIComponent(jobId)}/events`, origin), {
                headers: { accept: 'text/event-stream' },
                redirect: 'error',
            });
            if (!sseRes.ok) {
                throw new Error(`SSE stream failed with HTTP ${sseRes.status}`);
            }
            return await consumeSseJobStream(sseRes, {
                onProgress: p => onProgress?.({ jobId: publicId, op, ...p }),
            });
        } finally {
            this.activeJobs.delete(publicId);
        }
    }

    async _cliFallback(op, imagePath, workdir) {
        const output = path.join(workdir, `cli-${randomUUID()}.png`);
        if (op === 'upscale.image') {
            const cli = process.env.VW_CLI || path.join(os.homedir(), 'Desktop', 'Github Repos', 'vault-commander', 'cli');
            const tool = path.join(cli, 'utils', 'realesrgan-ncnn-vulkan.exe');
            const models = path.join(cli, 'utils', 'models', 'upscalers');
            const names = await fs.readdir(models);
            const model = names.includes('realesrgan-x4plus.param') && names.includes('realesrgan-x4plus.bin')
                ? 'realesrgan-x4plus'
                : names.filter(n => n.endsWith('.param')).map(n => n.slice(0, -6)).find(n => names.includes(`${n}.bin`));
            if (!model) throw new Error('Vision service offline and no local Real-ESRGAN model found');
            await execFileAsync(tool, ['-i', imagePath, '-o', output, '-n', model, '-g', '0', '-m', models], {
                windowsHide: true,
                timeout: 120000,
            });
            return { image: output };
        }
        if (op === 'enhance.denoise') {
            await execFileAsync('magick', [`${imagePath}[0]`, '-statistic', 'Median', '3', output], {
                windowsHide: true,
                timeout: 120000,
            });
            return { image: output };
        }
        if (op === 'enhance.detail') {
            await execFileAsync('magick', [`${imagePath}[0]`, '-unsharp', '0x1.2+1.2+0.02', output], {
                windowsHide: true,
                timeout: 120000,
            });
            return { image: output };
        }
        throw new Error(`Vision service (${this.visionOrigin}) is offline for ${op}`);
    }

    async runOperation(op, rawInputs = {}, opts = {}) {
        if (!op || typeof op !== 'string') throw new Error('Operation ID is required');
        const jobId = rawInputs.jobId || `vp-${randomUUID()}`;
        // It names a folder that is deleted afterwards
        if (!/^[\w-]{1,80}$/.test(jobId)) throw new Error('Invalid job ID');
        const jobDir = path.join(this.stagingRoot, jobId);
        await fs.mkdir(jobDir, { recursive: true });

        try {
            const serviceInputs = {};
            let imageHash = null;
            let stagedImagePath = null;

            if (rawInputs.imageDataUrl) {
                const parsed = parseDataUrlPng(rawInputs.imageDataUrl);
                if (!parsed) throw new Error('Invalid imageDataUrl');
                imageHash = createHash('sha256').update(parsed.buffer).digest('hex').slice(0, 24);
                stagedImagePath = path.join(jobDir, `input.${parsed.ext}`);
                await fs.writeFile(stagedImagePath, parsed.buffer);
                serviceInputs.image = stagedImagePath;
            } else if (rawInputs.sourcePath && path.isAbsolute(rawInputs.sourcePath)) {
                stagedImagePath = rawInputs.sourcePath;
                serviceInputs.image = stagedImagePath;
            }

            for (const kind of ['mask', 'trimap']) {
                const dataUrl = rawInputs[`${kind}DataUrl`];
                if (!dataUrl) continue;
                const parsed = parseDataUrlPng(dataUrl);
                if (!parsed) throw new Error(`Invalid ${kind}DataUrl`);
                serviceInputs[kind] = path.join(jobDir, `${kind}.${parsed.ext}`);
                await fs.writeFile(serviceInputs[kind], parsed.buffer);
            }

            // Copy scalar/structured inputs supported by vision/upscale ops (aligned to server.py contract)
            for (const key of ['model', 'strength', 'fidelity', 'points', 'labels', 'box', 'bboxes', 'session_id', 'text', 'conf', 'outscale', 'tile_size', 'refine_matte',
                'skin_smooth', 'blemish_heal', 'eye_brighten', 'teeth_whiten', 'lip_enhance']) {
                if (rawInputs[key] !== undefined && rawInputs[key] !== '') {
                    serviceInputs[key] = rawInputs[key];
                }
            }
            // Map legacy/camelCase input keys to server.py field names
            if (op === 'image.edit') serviceInputs.prompt = rawInputs.prompt;
            else if (serviceInputs.text === undefined && rawInputs.prompt !== undefined && rawInputs.prompt !== '') {
                serviceInputs.text = rawInputs.prompt;
            }
            if (serviceInputs.conf === undefined && rawInputs.confidence !== undefined && rawInputs.confidence !== '') {
                serviceInputs.conf = rawInputs.confidence;
            }
            if (serviceInputs.outscale === undefined && rawInputs.scale !== undefined && rawInputs.scale !== '') {
                serviceInputs.outscale = rawInputs.scale;
            }
            if (serviceInputs.tile_size === undefined && rawInputs.tile !== undefined && rawInputs.tile !== '') {
                serviceInputs.tile_size = rawInputs.tile;
            }
            if (serviceInputs.refine_matte === undefined && rawInputs.refineMatte !== undefined && rawInputs.refineMatte !== '') {
                serviceInputs.refine_matte = Boolean(rawInputs.refineMatte);
            }
            if (serviceInputs.session_id === undefined && rawInputs.embedding_id !== undefined && rawInputs.embedding_id !== '') {
                serviceInputs.session_id = rawInputs.embedding_id;
            }
            // The service passes inputs straight to the model's function, which refuses names it does not know
            if (op !== 'face.restore') delete serviceInputs.fidelity;
            if (op === 'background.remove' && !serviceInputs.model) {
                serviceInputs.model = DEFAULT_BG_REMOVE_MODEL;
            } else if (op === 'detect.objects' && !serviceInputs.model) {
                serviceInputs.model = DEFAULT_DETECT_MODEL;
            } else if (op === 'depth.estimate' && !serviceInputs.model) {
                serviceInputs.model = DEFAULT_DEPTH_MODEL;
            }

            if (imageHash && op.startsWith('segment.') && !serviceInputs.session_id && this.embeddingCache.has(imageHash)) {
                serviceInputs.session_id = this.embeddingCache.get(imageHash);
            }

            // The same words give another picture each time
            const cacheKey = imageHash && op !== 'image.edit' && !rawInputs.maskDataUrl && !rawInputs.trimapDataUrl
                ? `${op}:${imageHash}:${JSON.stringify({ ...serviceInputs, image: undefined })}`
                : null;
            if (cacheKey && this.resultCache.has(cacheKey)) {
                return this.resultCache.get(cacheKey);
            }

            let outputs = null;
            let engine = 'vision';
            let lastErr = null;

            // 1. Primary: Vision service (7717)
            try {
                outputs = await this._runServiceJob(this.visionOrigin, op, serviceInputs, jobDir, jobId, opts.onProgress);
            } catch (visionErr) {
                if (visionErr.cancelled) throw visionErr;
                lastErr = visionErr;
            }

            // 2. Fallback: Upscale service (7711) for shared ops
            if (!outputs && SHARED_UPSCALE_OPS.has(op)) {
                const fallbackInputs = { image: serviceInputs.image };
                if (op === 'upscale.image' && serviceInputs.model) fallbackInputs.model = serviceInputs.model;
                if (op === 'face.restore' && serviceInputs.strength !== undefined) fallbackInputs.strength = serviceInputs.strength;
                try {
                    outputs = await this._runServiceJob(this.upscaleOrigin, op, fallbackInputs, jobDir, `${jobId}-up`, opts.onProgress, jobId);
                    engine = 'upscale';
                } catch (upErr) {
                    if (upErr.cancelled) throw upErr;
                    if (!lastErr || isConnectionError(lastErr) || !isConnectionError(upErr)) {
                        lastErr = upErr;
                    }
                }
            }

            // 3. Local CLI fallback for upscale / denoise / detail when services are offline. An error the service
            //    itself reports is shown, not papered over with a simple filter.
            if (!outputs && stagedImagePath && isConnectionError(lastErr) && ['upscale.image', 'enhance.denoise', 'enhance.detail'].includes(op)) {
                try {
                    outputs = await this._cliFallback(op, stagedImagePath, jobDir);
                    engine = 'local';
                } catch (cliErr) {
                    lastErr = cliErr;
                }
            }

            if (!outputs) {
                throw lastErr || new Error(`Operation ${op} failed`);
            }

            const sessionId = outputs.session_id || outputs.embedding_id;
            if (imageHash && sessionId) {
                this.embeddingCache.set(imageHash, sessionId);
            }

            // Convert output file artifacts into inline data URLs before cleaning up jobDir
            const response = { ok: true, jobId, engine, ...outputs };
            if (sessionId && !response.session_id) {
                response.session_id = sessionId;
            }
            const imageOut = outputs.image || outputs.image_path || outputs.cutout_path;
            const maskOut = outputs.mask || outputs.mask_path;
            const depthOut = outputs.depth || outputs.depth_path;
            if (imageOut && typeof imageOut === 'string') {
                response.imageDataUrl = await fileToDataUrl(imageOut);
            }
            if (maskOut && typeof maskOut === 'string') {
                response.maskDataUrl = await fileToDataUrl(maskOut);
            }
            if (depthOut && typeof depthOut === 'string') {
                response.depthDataUrl = await fileToDataUrl(depthOut);
            }

            // A stand-in result is not kept: the service may be back next time
            if (cacheKey && engine !== 'local') {
                if (this.resultCache.size >= this.maxCacheEntries) {
                    const oldest = this.resultCache.keys().next().value;
                    this.resultCache.delete(oldest);
                }
                this.resultCache.set(cacheKey, response);
            }

            return response;
        } finally {
            await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
        }
    }

    async cancelJob(jobId) {
        const job = this.activeJobs.get(jobId);
        if (!job) return { ok: false };
        try {
            return await this._jsonFetch(job.origin, `/jobs/${encodeURIComponent(job.jobId)}/cancel`, {
                method: 'POST',
                timeoutMs: 3000,
            });
        } catch (err) {
            return { ok: false, error: err.message };
        }
    }

    async unloadAll() {
        const [v, u] = await Promise.allSettled([
            this._jsonFetch(this.visionOrigin, '/unload', { method: 'POST', timeoutMs: 5000 }),
            this._jsonFetch(this.upscaleOrigin, '/unload', { method: 'POST', timeoutMs: 5000 }),
        ]);
        return {
            vision: v.status === 'fulfilled' ? v.value : { unloaded: false },
            upscale: u.status === 'fulfilled' ? u.value : { unloaded: false },
        };
    }
}

module.exports = {
    DEFAULT_VISION_URL,
    DEFAULT_UPSCALE_URL,
    DEFAULT_CONDUCTOR_URL,
    DEFAULT_BG_REMOVE_MODEL,
    DEFAULT_DETECT_MODEL,
    DEFAULT_DEPTH_MODEL,
    parseDataUrlPng,
    consumeSseJobStream,
    AiBridge,
};
