'use strict';

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        const ColorEngine = require('./color-engine');
        const Layers = require('./layers');
        const Presets = require('./presets');
        const ShadersTonalColor = require('./shaders/tonal-color');
        const ShadersDetailBlur = require('./shaders/detail-blur');
        const ShadersWarpStylize = require('./shaders/warp-stylize');
        module.exports = factory(ColorEngine, Layers, Presets, ShadersTonalColor, ShadersDetailBlur, ShadersWarpStylize);
    } else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.WebGLEngine = factory(
            root.VaultEditor.ColorEngine,
            root.VaultEditor.Layers,
            root.VaultEditor.Presets,
            root.VaultEditor.ShadersTonalColor,
            root.VaultEditor.ShadersDetailBlur,
            root.VaultEditor.ShadersWarpStylize
        );
    }
})(typeof window !== 'undefined' ? window : globalThis, function (
    ColorEngine,
    Layers,
    Presets,
    ShadersTonalColor,
    ShadersDetailBlur,
    ShadersWarpStylize
) {
    const { clamp, clamp01, buildCurveLut, hexToRgb, computeGamutWarning } = ColorEngine;
    const { isNeutralAdjustments, defaultAdjustmentParams } = Layers;
    const { applyPresetParams } = Presets;
    const {
        VERTEX_SHADER_300ES,
        FRAGMENT_TONAL_COLOR_300ES,
        hasAdvancedCpuOnlyColorOps,
        applyTonalColorCpu,
    } = ShadersTonalColor;
    const {
        FRAGMENT_GAUSSIAN_BLUR_300ES,
        FRAGMENT_DETAIL_SHARPEN_300ES,
        hasDetailBlurOps,
        applyDetailBlurCpu,
    } = ShadersDetailBlur;
    const {
        FRAGMENT_WARP_STYLIZE_300ES,
        hasWarpStylizeOps,
        hasCpuOnlyWarpOps,
        applyWarpStylizeCpu,
    } = ShadersWarpStylize;

    function resolveEffectiveParams(params) {
        if (!params) return defaultAdjustmentParams();
        if (params.preset && params.preset !== 'none') {
            return applyPresetParams(params, params.preset, params.presetIntensity ?? 1);
        }
        return params;
    }

    function hasCpuOnlyDetailOps(p) {
        if (!p) return false;
        const blurMode = p.blurMode || 'gaussian';
        return (
            (p.denoiseLuma || 0) > 0.001 ||
            (p.denoiseColor || 0) > 0.001 ||
            (p.highPass || 0) > 0.05 ||
            ((p.blur || 0) > 0.02 && blurMode !== 'gaussian')
        );
    }

    /**
     * Pure deterministic CPU filter pipeline (Warp -> Tonal/Color -> Detail/Blur -> Stylize/Frame).
     * Used when WebGL2 is unavailable or when CPU-specialized kernels are active.
     */
    function applyAdjustmentsCpu(rgba, width, height, rawParams) {
        const p = resolveEffectiveParams(rawParams);
        if (isNeutralAdjustments(p)) return new Uint8ClampedArray(rgba);

        let cur = new Uint8ClampedArray(rgba);

        // 1. Tonal & Color pass
        cur = applyTonalColorCpu(cur, width, height, p);

        // 2. Detail, Denoise & Blur pass
        if (hasDetailBlurOps(p)) {
            cur = applyDetailBlurCpu(cur, width, height, p);
        }

        // 3. Warp & Stylize pass
        if (hasWarpStylizeOps(p)) {
            cur = applyWarpStylizeCpu(cur, width, height, p);
        }

        return cur;
    }

    function compileShader(gl, type, source) {
        const sh = gl.createShader(type);
        gl.shaderSource(sh, source);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
            const log = gl.getShaderInfoLog(sh) || 'Shader compile error';
            gl.deleteShader(sh);
            throw new Error(log);
        }
        return sh;
    }

    function createProgram(gl, vsSource, fsSource) {
        const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
        const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
        const prog = gl.createProgram();
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fs);
        gl.linkProgram(prog);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
            const log = gl.getProgramInfoLog(prog) || 'Program link error';
            gl.deleteProgram(prog);
            throw new Error(log);
        }
        return prog;
    }

    // What decides a pixel's colour from its own colour alone, before the last two steps, which have hard edges
    const COLOR_KEYS = [
        'brightness', 'contrast', 'exposure', 'highlights', 'shadows', 'whites', 'blacks', 'gamma', 'luminosity', 'levels', 'curves',
        'hdrToneMap', 'hdrLook', 'sdrRolloff', 'warmth', 'tint', 'saturate', 'vibrance', 'hue', 'hslBands', 'colorBalance', 'channelMixer',
        'splitToning', 'bwMixer', 'grayscale', 'sepia', 'invert', 'duotone', 'lut', 'lutIntensity',
    ];
    const LUT_SIZE = 49;
    const COARSE_PIXELS = 600000;

    /** Some colour settings have no shader. They become a colour table, which the graphics card reads at once. */
    function bakeColors(p) {
        const n = LUT_SIZE;
        const grid = new Uint8ClampedArray(n * n * n * 4);
        for (let b = 0, i = 0; b < n; b++) {
            for (let g = 0; g < n; g++) {
                for (let r = 0; r < n; r++, i += 4) {
                    grid[i] = (r * 255) / (n - 1);
                    grid[i + 1] = (g * 255) / (n - 1);
                    grid[i + 2] = (b * 255) / (n - 1);
                    grid[i + 3] = 255;
                }
            }
        }
        const colors = applyTonalColorCpu(grid, n * n, n, { ...p, posterize: 0, threshold: 0 });
        const data = new Float32Array(n * n * n * 3);
        for (let i = 0, j = 0; i < colors.length; i += 4) for (let c = 0; c < 3; c++) data[j++] = colors[i + c] / 255;
        return { size: n, domainMin: [0, 0, 0], domainMax: [1, 1, 1], data };
    }

    class EditorRenderEngine {
        constructor(opts = {}) {
            this.coarse = false;        // while a slider moves: slow filters work on a smaller picture
            this.usedCoarse = false;
            this.exact = false;         // for the file that is written: no colour table, every pixel worked out
            this._baked = null;
            this.forceSoftware = !!opts.forceSoftware;
            this.maxTextureSizeOverride = opts.maxTextureSize || null;
            this.gl = null;
            this.glCanvas = null;
            this.programs = null;
            this.vao = null;
            this.curvesTex = null;
            this.lut3DTex = null;
            this._cachedLutRef = null;
            this.fboA = null;
            this.fboB = null;
            this.texA = null;
            this.texB = null;
            this.fboW = 0;
            this.fboH = 0;
            this.maxTextureSize = 4096;

            if (!this.forceSoftware) {
                this._initWebGL2();
            }
        }

        _initWebGL2() {
            if (typeof document === 'undefined') return;
            try {
                const c = typeof OffscreenCanvas !== 'undefined'
                    ? new OffscreenCanvas(16, 16)
                    : document.createElement('canvas');
                const gl = c.getContext('webgl2', {
                    alpha: true,
                    premultipliedAlpha: false,
                    preserveDrawingBuffer: true,
                    antialias: false,
                    depth: false,
                    stencil: false,
                });
                if (!gl) return;

                const programs = {
                    tonal: createProgram(gl, VERTEX_SHADER_300ES, FRAGMENT_TONAL_COLOR_300ES),
                    blur: createProgram(gl, VERTEX_SHADER_300ES, FRAGMENT_GAUSSIAN_BLUR_300ES),
                    detail: createProgram(gl, VERTEX_SHADER_300ES, FRAGMENT_DETAIL_SHARPEN_300ES),
                    warp: createProgram(gl, VERTEX_SHADER_300ES, FRAGMENT_WARP_STYLIZE_300ES),
                };

                this.glCanvas = c;
                this.gl = gl;
                this.programs = programs;
                this.vao = gl.createVertexArray();
                this.maxTextureSize = this.maxTextureSizeOverride || gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096;
                gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
                gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
                gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
            } catch (_) {
                this.gl = null;
                this.programs = null;
            }
        }

        isUsingWebGL2() {
            return !!(this.gl && this.programs && !this.forceSoftware);
        }

        getMaxTextureSize() {
            return this.maxTextureSizeOverride || this.maxTextureSize || 4096;
        }

        _createRgbaTexture(w, h, data = null) {
            const gl = this.gl;
            const tex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
            return tex;
        }

        _ensurePingPong(w, h) {
            const gl = this.gl;
            if (this.fboA && this.fboW === w && this.fboH === h) return;
            if (this.fboA) gl.deleteFramebuffer(this.fboA);
            if (this.fboB) gl.deleteFramebuffer(this.fboB);
            if (this.texA) gl.deleteTexture(this.texA);
            if (this.texB) gl.deleteTexture(this.texB);

            this.texA = this._createRgbaTexture(w, h, null);
            this.texB = this._createRgbaTexture(w, h, null);

            this.fboA = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboA);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texA, 0);

            this.fboB = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboB);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texB, 0);

            this.fboW = w;
            this.fboH = h;
        }

        _uploadCurvesTex(curves) {
            const gl = this.gl;
            if (!this.curvesTex) {
                this.curvesTex = this._createRgbaTexture(256, 1, null);
            }
            const master = curves?.rgb ? buildCurveLut(curves.rgb) : null;
            const cr = curves?.r ? buildCurveLut(curves.r) : null;
            const cg = curves?.g ? buildCurveLut(curves.g) : null;
            const cb = curves?.b ? buildCurveLut(curves.b) : null;
            const buf = new Uint8Array(256 * 4);
            for (let i = 0; i < 256; i++) {
                buf[i * 4] = Math.round((master ? master[i] : i / 255) * 255);
                buf[i * 4 + 1] = Math.round((cr ? cr[i] : i / 255) * 255);
                buf[i * 4 + 2] = Math.round((cg ? cg[i] : i / 255) * 255);
                buf[i * 4 + 3] = Math.round((cb ? cb[i] : i / 255) * 255);
            }
            gl.bindTexture(gl.TEXTURE_2D, this.curvesTex);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        }

        _uploadLut3D(lut) {
            const gl = this.gl;
            if (this._cachedLutRef === lut && this.lut3DTex) return;
            if (this.lut3DTex) {
                gl.deleteTexture(this.lut3DTex);
                this.lut3DTex = null;
            }
            if (!lut || !lut.data || !lut.size) {
                this._cachedLutRef = null;
                return;
            }
            const N = lut.size;
            const bytes = new Uint8Array(N * N * N * 4);
            for (let i = 0, j = 0; i < lut.data.length; i += 3, j += 4) {
                bytes[j] = Math.round(clamp01(lut.data[i]) * 255);
                bytes[j + 1] = Math.round(clamp01(lut.data[i + 1]) * 255);
                bytes[j + 2] = Math.round(clamp01(lut.data[i + 2]) * 255);
                bytes[j + 3] = 255;
            }
            const tex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_3D, tex);
            gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
            gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, N, N, N, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
            this.lut3DTex = tex;
            this._cachedLutRef = lut;
        }

        _runWebGLTile(tileBytes, w, h, p) {
            const gl = this.gl;
            this._ensurePingPong(w, h);
            gl.viewport(0, 0, w, h);
            gl.bindVertexArray(this.vao);

            // Upload input into texA
            gl.bindTexture(gl.TEXTURE_2D, this.texA);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, tileBytes);

            let srcTex = this.texA;
            let dstFbo = this.fboB;
            let dstTex = this.texB;
            const swap = () => {
                const prevSrc = srcTex;
                srcTex = dstTex;
                dstTex = prevSrc;
                dstFbo = srcTex === this.texA ? this.fboB : this.fboA;
            };

            // Pass 1: Tonal & Color
            {
                const prog = this.programs.tonal;
                gl.useProgram(prog);
                gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
                gl.uniform1i(gl.getUniformLocation(prog, 'uTex'), 0);

                // Making a texture binds it: each to its own unit, or it takes the place of the picture
                gl.activeTexture(gl.TEXTURE1);
                const hasCurves = !!(p.curves && (p.curves.rgb || p.curves.r || p.curves.g || p.curves.b));
                gl.uniform1i(gl.getUniformLocation(prog, 'uCurvesTex'), 1);
                gl.uniform1i(gl.getUniformLocation(prog, 'uHasCurves'), hasCurves ? 1 : 0);
                if (!this.curvesTex) {
                    this.curvesTex = this._createRgbaTexture(256, 1, null);
                }
                if (hasCurves) {
                    this._uploadCurvesTex(p.curves);
                }
                gl.bindTexture(gl.TEXTURE_2D, this.curvesTex);

                gl.activeTexture(gl.TEXTURE2);
                const hasLut = !!(p.lut && p.lut.data && p.lut.size);
                gl.uniform1i(gl.getUniformLocation(prog, 'uLut3D'), 2);
                gl.uniform1i(gl.getUniformLocation(prog, 'uHasLut3D'), hasLut ? 1 : 0);
                if (hasLut) {
                    this._uploadLut3D(p.lut);
                    gl.uniform1f(gl.getUniformLocation(prog, 'uLutIntensity'), clamp01(p.lutIntensity ?? 1));
                } else if (!this.lut3DTex) {
                    const dummy = gl.createTexture();
                    gl.bindTexture(gl.TEXTURE_3D, dummy);
                    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
                    this.lut3DTex = dummy;
                    this._cachedLutRef = null;
                }
                gl.bindTexture(gl.TEXTURE_3D, this.lut3DTex);
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D, srcTex);

                gl.uniform1f(gl.getUniformLocation(prog, 'uBrightness'), Number(p.brightness ?? 1));
                gl.uniform1f(gl.getUniformLocation(prog, 'uContrast'), Number(p.contrast ?? 1));
                gl.uniform1f(gl.getUniformLocation(prog, 'uExposure'), Number(p.exposure ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uGamma'), Number(p.gamma ?? 1));
                gl.uniform1f(gl.getUniformLocation(prog, 'uHighlights'), Number(p.highlights ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uShadows'), Number(p.shadows ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uWhites'), Number(p.whites ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uBlacks'), Number(p.blacks ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uLuminosity'), Number(p.luminosity ?? 0));

                const lv = p.levels || {};
                gl.uniform4f(
                    gl.getUniformLocation(prog, 'uLevelsInOut'),
                    lv.inBlack ?? 0, lv.inWhite ?? 1, lv.outBlack ?? 0, lv.outWhite ?? 1
                );
                gl.uniform1f(gl.getUniformLocation(prog, 'uLevelsGamma'), lv.inGamma ?? 1);
                gl.uniform2f(gl.getUniformLocation(prog, 'uLevelsR'), lv.rInBlack ?? 0, lv.rInWhite ?? 1);
                gl.uniform2f(gl.getUniformLocation(prog, 'uLevelsG'), lv.gInBlack ?? 0, lv.gInWhite ?? 1);
                gl.uniform2f(gl.getUniformLocation(prog, 'uLevelsB'), lv.bInBlack ?? 0, lv.bInWhite ?? 1);

                const hdrModes = { none: 0, aces: 1, filmic: 2, reinhard: 3 };
                gl.uniform1i(gl.getUniformLocation(prog, 'uHdrMode'), hdrModes[p.hdrToneMap] || 0);
                gl.uniform1f(gl.getUniformLocation(prog, 'uHdrLook'), Number(p.hdrLook ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uSdrRolloff'), Number(p.sdrRolloff ?? 0));

                gl.uniform1f(gl.getUniformLocation(prog, 'uWarmth'), Number(p.warmth ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uTint'), Number(p.tint ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uSaturate'), Number(p.saturate ?? 1));
                gl.uniform1f(gl.getUniformLocation(prog, 'uVibrance'), Number(p.vibrance ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uHue'), Number(p.hue ?? 0));

                gl.uniform1f(gl.getUniformLocation(prog, 'uGrayscale'), Number(p.grayscale ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uSepia'), Number(p.sepia ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uInvert'), Number(p.invert ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uPosterize'), Number(p.posterize ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uThreshold'), Number(p.threshold ?? 0));

                const hasDuo = !!(p.duotone && (p.duotone.amount ?? 1) > 0);
                gl.uniform1i(gl.getUniformLocation(prog, 'uHasDuotone'), hasDuo ? 1 : 0);
                if (hasDuo) {
                    const dk = hexToRgb(p.duotone.dark || '#1a1033');
                    const lt = hexToRgb(p.duotone.light || '#f6d365');
                    gl.uniform3f(gl.getUniformLocation(prog, 'uDuotoneDark'), dk[0] / 255, dk[1] / 255, dk[2] / 255);
                    gl.uniform3f(gl.getUniformLocation(prog, 'uDuotoneLight'), lt[0] / 255, lt[1] / 255, lt[2] / 255);
                    gl.uniform1f(gl.getUniformLocation(prog, 'uDuotoneAmount'), clamp01(p.duotone.amount ?? 1));
                }

                gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
                swap();
            }

            // Pass 2: Separable Gaussian Blur (2 passes: horizontal + vertical)
            if ((p.blur || 0) > 0.02) {
                const prog = this.programs.blur;
                gl.useProgram(prog);
                gl.uniform1f(gl.getUniformLocation(prog, 'uSigma'), Number(p.blur));

                // Horizontal
                gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D, srcTex);
                gl.uniform1i(gl.getUniformLocation(prog, 'uTex'), 0);
                gl.uniform2f(gl.getUniformLocation(prog, 'uDirection'), 1 / Math.max(1, w), 0);
                gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
                swap();

                // Vertical
                gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D, srcTex);
                gl.uniform1i(gl.getUniformLocation(prog, 'uTex'), 0);
                gl.uniform2f(gl.getUniformLocation(prog, 'uDirection'), 0, 1 / Math.max(1, h));
                gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
                swap();
            }

            // Pass 3: Detail & Sharpen
            if (
                (p.sharpen || 0) > 0.001 ||
                (p.lumaSharpen || 0) > 0.001 ||
                Math.abs(p.clarity || 0) > 0.001 ||
                Math.abs(p.texture || 0) > 0.001 ||
                Math.abs(p.dehaze || 0) > 0.001
            ) {
                const prog = this.programs.detail;
                gl.useProgram(prog);
                gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D, srcTex);
                gl.uniform1i(gl.getUniformLocation(prog, 'uTex'), 0);
                gl.uniform2f(gl.getUniformLocation(prog, 'uTexelSize'), 1 / Math.max(1, w), 1 / Math.max(1, h));
                gl.uniform1f(gl.getUniformLocation(prog, 'uSharpen'), Number(p.sharpen ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uLumaSharpen'), Number(p.lumaSharpen ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uClarity'), Number(p.clarity ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uTexture'), Number(p.texture ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uDehaze'), Number(p.dehaze ?? 0));
                gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
                swap();
            }

            // Pass 4: Warp & Stylize
            if (hasWarpStylizeOps(p)) {
                const prog = this.programs.warp;
                gl.useProgram(prog);
                gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D, srcTex);
                gl.uniform1i(gl.getUniformLocation(prog, 'uTex'), 0);
                gl.uniform2f(gl.getUniformLocation(prog, 'uResolution'), w, h);
                gl.uniform1f(gl.getUniformLocation(prog, 'uLensDistortion'), Number(p.lensDistortion ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uSwirl'), Number(p.swirl ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uPinch'), Number(p.pinch ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uWaveAmp'), Number(p.waveAmp ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uWaveFreq'), Number(p.waveFreq ?? 4));
                gl.uniform1f(gl.getUniformLocation(prog, 'uChromaticAberration'), Number(p.chromaticAberration ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uVignette'), Number(p.vignette ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uGrain'), Number(p.grain ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uHalftone'), Number(p.halftone ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uPixelate'), Number(p.pixelate ?? 0));
                gl.uniform1f(gl.getUniformLocation(prog, 'uEmboss'), Number(p.emboss ?? 0));
                gl.uniform1i(gl.getUniformLocation(prog, 'uEdgeMode'), p.edgeDetect === 'sobel' ? 1 : 0);
                gl.uniform1f(gl.getUniformLocation(prog, 'uGlitch'), Number(p.glitch ?? 0));
                gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
                swap();
            }

            // Read back from the FBO holding srcTex
            const readFbo = srcTex === this.texA ? this.fboA : this.fboB;
            gl.bindFramebuffer(gl.FRAMEBUFFER, readFbo);
            const out = new Uint8Array(w * h * 4);
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            return new Uint8ClampedArray(out.buffer);
        }

        _withBakedColors(p) {
            const key = JSON.stringify(COLOR_KEYS.map(name => (name === 'lut' ? null : p[name])));
            if (this._baked?.key !== key || this._baked.lut !== p.lut) this._baked = { key, lut: p.lut, table: bakeColors(p) };
            const neutral = defaultAdjustmentParams();
            const rest = { ...p, preset: 'none' };
            for (const name of COLOR_KEYS) rest[name] = neutral[name];
            return { ...rest, lut: this._baked.table, lutIntensity: 1 };
        }

        /** The same filters on a smaller picture, for as long as a slider is moving. */
        _applyCoarse(rgba, width, height, p) {
            this.usedCoarse = true;
            const k = Math.sqrt(COARSE_PIXELS / (width * height));
            const w = Math.max(1, Math.round(width * k)), h = Math.max(1, Math.round(height * k));
            const canvas = (cw, ch) => Object.assign(document.createElement('canvas'), { width: cw, height: ch });
            const full = canvas(width, height), small = canvas(w, h);
            const fullContext = full.getContext('2d'), smallContext = small.getContext('2d');
            fullContext.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
            smallContext.drawImage(full, 0, 0, w, h);
            const scaled = { ...p, preset: 'none' };
            for (const name of ['blur', 'highPass', 'waveAmp', 'chromaticAberration']) scaled[name] = (p[name] || 0) * k;
            for (const name of ['pixelate', 'halftone']) if (p[name]) scaled[name] = Math.max(2, p[name] * k);
            if (p.oilPaint) scaled.oilPaint = Math.max(1, Math.round(p.oilPaint * k));
            if (p.frame) scaled.frame = { ...p.frame, width: p.frame.width * k };
            if (p.depthMap) {
                scaled.depthMap = new Uint8Array(w * h);
                for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) scaled.depthMap[y * w + x] = p.depthMap[Math.floor(y / k) * width + Math.floor(x / k)] ?? 0;
            }
            const pixels = this.applyAdjustments(smallContext.getImageData(0, 0, w, h).data, w, h, scaled);
            smallContext.putImageData(new ImageData(pixels, w, h), 0, 0);
            fullContext.clearRect(0, 0, width, height);
            fullContext.imageSmoothingQuality = 'high';
            fullContext.drawImage(small, 0, 0, width, height);
            return fullContext.getImageData(0, 0, width, height).data;
        }

        /**
         * Apply full adjustment pipeline to an RGBA buffer.
         * Uses WebGL2 when available and pure GPU-compatible; seamlessly tiles when exceeding
         * MAX_TEXTURE_SIZE; falls back deterministically to CPU when needed.
         */
        applyAdjustments(rgba, width, height, rawParams) {
            let p = resolveEffectiveParams(rawParams);
            if (isNeutralAdjustments(p)) return new Uint8ClampedArray(rgba);

            const slow = hasCpuOnlyDetailOps(p) || hasCpuOnlyWarpOps(p);
            if (this.coarse && slow && width * height > COARSE_PIXELS && typeof document !== 'undefined') {
                return this._applyCoarse(rgba, width, height, p);
            }
            if (this.isUsingWebGL2() && !slow && !this.exact && hasAdvancedCpuOnlyColorOps(p)) p = this._withBakedColors(p);

            const needsCpu = !this.isUsingWebGL2() || slow || hasAdvancedCpuOnlyColorOps(p);

            const maxTex = this.getMaxTextureSize();

            // Global geometric warps (swirl, pinch, lensDistortion, vignette) depend on full-canvas normalized UVs,
            // so if the image exceeds MAX_TEXTURE_SIZE and uses global UV warps, run deterministic CPU directly.
            const hasGlobalUvOps =
                Math.abs(p.lensDistortion || 0) > 1e-4 ||
                Math.abs(p.swirl || 0) > 1e-4 ||
                Math.abs(p.pinch || 0) > 1e-4 ||
                Math.abs(p.vignette || 0) > 1e-4;

            if (needsCpu || ((width > maxTex || height > maxTex) && hasGlobalUvOps)) {
                return applyAdjustmentsCpu(rgba, width, height, p);
            }

            if (width <= maxTex && height <= maxTex) {
                const bytes = new Uint8Array(rgba.buffer, rgba.byteOffset, width * height * 4);
                return this._runWebGLTile(bytes, width, height, p);
            }

            // Tiled full-resolution GPU export with overlap apron for blur/detail kernels
            const pad = Math.min(64, Math.max(8, Math.ceil((p.blur || 0) * 3) + 8));
            const innerMax = Math.max(64, maxTex - pad * 2);
            const out = new Uint8ClampedArray(width * height * 4);

            for (let y0 = 0; y0 < height; y0 += innerMax) {
                const y1 = Math.min(height, y0 + innerMax);
                const py0 = Math.max(0, y0 - pad);
                const py1 = Math.min(height, y1 + pad);
                const th = py1 - py0;

                for (let x0 = 0; x0 < width; x0 += innerMax) {
                    const x1 = Math.min(width, x0 + innerMax);
                    const px0 = Math.max(0, x0 - pad);
                    const px1 = Math.min(width, x1 + pad);
                    const tw = px1 - px0;

                    const tileIn = new Uint8Array(tw * th * 4);
                    for (let ty = 0; ty < th; ty++) {
                        const srcStart = ((py0 + ty) * width + px0) * 4;
                        tileIn.set(rgba.subarray(srcStart, srcStart + tw * 4), ty * tw * 4);
                    }

                    const tileOut = this._runWebGLTile(tileIn, tw, th, p);
                    const ox = x0 - px0;
                    const oy = y0 - py0;
                    const copyW = x1 - x0;
                    const copyH = y1 - y0;

                    for (let cy = 0; cy < copyH; cy++) {
                        const tRowStart = ((oy + cy) * tw + ox) * 4;
                        const dRowStart = ((y0 + cy) * width + x0) * 4;
                        out.set(tileOut.subarray(tRowStart, tRowStart + copyW * 4), dRowStart);
                    }
                }
            }
            return out;
        }

        /**
         * Composite an `EditorDocument` (including layer stack + liveAdjustments),
         * supporting Before/After split or hold comparison and soft-proof gamut warning.
         */
        compositeDocument(doc, opts = {}) {
            const compareMode = opts.compareMode || 'off'; // 'off' | 'hold' | 'split'
            const splitPos = clamp01(opts.splitPos ?? 0.5);
            const adjustFn = (buf, w, h, params) => this.applyAdjustments(buf, w, h, params);

            if (compareMode === 'hold' && opts.beforePixels && opts.beforeWidth === doc.width && opts.beforeHeight === doc.height) {
                return new Uint8ClampedArray(opts.beforePixels);
            }

            let composited = doc.composite(adjustFn);

            if (opts.gamutProofSpace) {
                const gw = computeGamutWarning(composited, doc.colorSpace || 'srgb', opts.gamutProofSpace);
                composited = gw.overlay;
            }

            if (compareMode === 'split' && opts.beforePixels && opts.beforeWidth === doc.width && opts.beforeHeight === doc.height) {
                const splitX = Math.round(doc.width * splitPos);
                const before = opts.beforePixels;
                for (let y = 0; y < doc.height; y++) {
                    const rowOffset = y * doc.width * 4;
                    const endOffset = rowOffset + splitX * 4;
                    composited.set(before.subarray(rowOffset, endOffset), rowOffset);
                }
            }

            return composited;
        }

        /**
         * Composite and synchronously blit onto a 2D `<canvas>` element,
         * preserving its 2D context for readback (`ctx.getImageData`) and overlay drawing.
         */
        renderDocumentToCanvas(doc, target2dCanvas, opts = {}) {
            if (!doc || !target2dCanvas) return null;
            const pixels = this.compositeDocument(doc, opts);
            if (target2dCanvas.width !== doc.width) target2dCanvas.width = doc.width;
            if (target2dCanvas.height !== doc.height) target2dCanvas.height = doc.height;
            const ctx = target2dCanvas.getContext('2d');
            if (ctx) {
                const imgData = typeof ImageData !== 'undefined'
                    ? new ImageData(new Uint8ClampedArray(pixels), doc.width, doc.height)
                    : { data: pixels, width: doc.width, height: doc.height };
                ctx.putImageData(imgData, 0, 0);
            }
            return pixels;
        }

        dispose() {
            const gl = this.gl;
            if (!gl) return;
            if (this.fboA) gl.deleteFramebuffer(this.fboA);
            if (this.fboB) gl.deleteFramebuffer(this.fboB);
            if (this.texA) gl.deleteTexture(this.texA);
            if (this.texB) gl.deleteTexture(this.texB);
            if (this.curvesTex) gl.deleteTexture(this.curvesTex);
            if (this.lut3DTex) gl.deleteTexture(this.lut3DTex);
            if (this.vao) gl.deleteVertexArray(this.vao);
            if (this.programs) {
                for (const prog of Object.values(this.programs)) gl.deleteProgram(prog);
            }
            this.gl = null;
            this.programs = null;
        }
    }

    return {
        resolveEffectiveParams,
        applyAdjustmentsCpu,
        EditorRenderEngine,
    };
});
