/* ==========================================================================
   Vault Explorer — Modular In-App Image Viewer (Maximized Lightbox)
   Includes: Slideshow autoplay, Zoom, Pan, AI Super-Res/Denoise/Edge,
   and direct bridge into the Canvas Photo Editor.
   ========================================================================== */

(function () {
    let currentImageIndex = -1;
    let imagesInGrid = [];
    let scale = 1;
    let translateX = 0;
    let translateY = 0;
    let isDragging = false;
    let startX = 0;
    let startY = 0;
    let slideshowTimer = null;
    let _activeAiBtn = null;
    let viewRevision = 0;
    let loadRevision = 0;
    let returnFocus = null;

    function clearAiVisuals() {
        if (_activeAiBtn) {
            _activeAiBtn.classList.remove('applied');
            _activeAiBtn.style.boxShadow = 'none';
            _activeAiBtn.style.background = '';
            _activeAiBtn.style.borderColor = '';
            _activeAiBtn = null;
        }
    }

    // Inject styles dynamically to keep everything self-contained and modular
    const styleEl = document.createElement('style');
    styleEl.innerHTML = `
        .image-viewer-modal {
            position: fixed;
            top: 0;
            left: 0;
            width: 100vw;
            height: 100vh;
            background: var(--vault-console-bg);
            z-index: 99999;
            display: none;
            flex-direction: column;
            align-items: center;
            justify-content: space-between;
            color: #ffffff;
            font-family: var(--font-body, system-ui, sans-serif);
            user-select: none;
            opacity: 0;
            transition: opacity 0.25s cubic-bezier(0.16, 1, 0.3, 1);
            box-sizing: border-box;
        }

        .image-viewer-modal.active {
            opacity: 1;
            display: flex;
        }

        .iv-top-bar {
            width: 100%;
            padding: 16px 28px;
            display: flex;
            justify-content: space-between;
            align-items: center;
            background: var(--vault-console-surface);
            z-index: 10;
            box-sizing: border-box;
        }

        .iv-filename {
            font-size: 14px;
            font-weight: 700;
            letter-spacing: 0.03em;
            color: var(--vault-accent, #B07CFF);
            max-width: 65%;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            font-family: var(--font-mono, monospace);
        }

        .iv-close-btn {
            background: rgba(255, 255, 255, 0.1);
            border: 1px solid rgba(255,255,255,0.15);
            color: #ffffff;
            border-radius: 50%;
            width: 36px;
            height: 36px;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            transition: all 0.2s ease;
        }

        .iv-close-btn:hover {
            background: var(--vault-danger, #FF6B7A);
            border-color: transparent;
            transform: scale(1.05);
        }

        .iv-main-container {
            flex: 1;
            width: 100%;
            display: flex;
            align-items: center;
            justify-content: center;
            position: relative;
            overflow: hidden;
        }

        .iv-image-wrapper {
            position: relative;
            max-width: 92%;
            max-height: 85%;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: grab;
            transition: transform 0.1s ease-out;
            touch-action: none;
        }

        .iv-image-wrapper:active {
            cursor: grabbing;
        }

        .iv-image {
            max-width: 100%;
            max-height: 100%;
            object-fit: contain;
            box-shadow: 0 25px 60px rgba(0,0,0,0.6);
            border-radius: 8px;
            pointer-events: none;
            transition: transform 0.2s ease;
        }

        .iv-nav-btn {
            position: absolute;
            top: 50%;
            transform: translateY(-50%);
            background: rgba(0, 0, 0, 0.5);
            border: 1px solid rgba(255, 255, 255, 0.15);
            color: #ffffff;
            width: 50px;
            height: 50px;
            border-radius: 50%;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            z-index: 15;
            transition: all 0.2s ease;
            opacity: 0.7;
        }

        .iv-nav-btn:hover {
            background: var(--vault-accent);
            border-color: transparent;
            color: var(--vt-primary, #0b0813);
            opacity: 1;
            transform: translateY(-50%) scale(1.08);
        }

        .iv-prev-btn { left: 24px; }
        .iv-next-btn { right: 24px; }

        .iv-bottom-bar {
            width: 100%;
            padding: 16px 24px 20px;
            background: linear-gradient(to top, rgba(0,0,0,0.8), rgba(0,0,0,0));
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 12px;
            z-index: 10;
            box-sizing: border-box;
        }

        .iv-toolbar {
            display: flex;
            align-items: center;
            gap: 8px;
            background: rgba(19, 16, 28, 0.85);
            border: 1px solid var(--vault-border, rgba(255, 255, 255, 0.1));
            padding: 6px 14px;
            border-radius: 30px;
            backdrop-filter: blur(12px);
            box-shadow: 0 8px 32px rgba(0,0,0,0.4);
        }

        .iv-tool-btn {
            background: transparent;
            border: none;
            color: #ffffff;
            padding: 6px 10px;
            border-radius: 16px;
            cursor: pointer;
            font-size: 11px;
            font-weight: 600;
            display: flex;
            align-items: center;
            gap: 5px;
            transition: all 0.15s ease;
            opacity: 0.85;
            font-family: var(--font-body);
        }

        .iv-tool-btn:hover {
            background: rgba(255, 255, 255, 0.12);
            opacity: 1;
        }

        .iv-tool-btn.active {
            background: var(--vault-accent);
            color: var(--vt-primary, #0b0813);
            opacity: 1;
        }

        .iv-divider {
            width: 1px;
            height: 18px;
            background: rgba(255,255,255,0.15);
            margin: 0 2px;
        }

        .iv-ai-section {
            display: flex;
            align-items: center;
            gap: 6px;
        }

        .iv-ai-badge {
            background: linear-gradient(135deg, #a855f7, #6366f1);
            color: #ffffff;
            font-size: 8px;
            font-weight: 800;
            text-transform: uppercase;
            padding: 2px 6px;
            border-radius: 4px;
            letter-spacing: 0.05em;
        }

        .iv-ai-btn {
            background: rgba(168, 85, 247, 0.15);
            border: 1px solid rgba(168, 85, 247, 0.35);
            color: #d8b4fe;
            border-radius: 16px;
            padding: 5px 11px;
            cursor: pointer;
            font-size: 11px;
            font-weight: 600;
            transition: all 0.2s ease;
            position: relative;
            font-family: var(--font-body);
        }

        .iv-ai-btn:hover {
            background: rgba(168, 85, 247, 0.35);
            border-color: #a855f7;
            color: #ffffff;
            box-shadow: 0 0 12px rgba(168, 85, 247, 0.4);
        }

        .iv-ai-btn.processing {
            opacity: 0.5;
            pointer-events: none;
            cursor: wait;
        }
        .iv-ai-btn.processing::after {
            content: '';
            position: absolute;
            top: 50%;
            left: 50%;
            width: 10px;
            height: 10px;
            margin-top: -5px;
            margin-left: -5px;
            border: 2px solid rgba(255,255,255,0.3);
            border-top-color: #ffffff;
            border-radius: 50%;
            animation: iv-spin 0.8s linear infinite;
        }
        @keyframes iv-spin {
            to { transform: rotate(360deg); }
        }

        .iv-stats {
            font-size: 11px;
            color: rgba(255, 255, 255, 0.5);
            font-family: var(--font-mono, monospace);
        }
        .iv-top-bar .iv-info-btn { margin-left: auto; margin-right: 10px; min-height: 36px; }
        .iv-tool-btn.is-on { color: var(--vault-accent, #B07CFF); }
        .iv-info { position: absolute; top: 0; right: 0; bottom: 0; width: 300px; padding: 16px; box-sizing: border-box;
            overflow-y: auto; background: var(--vault-console-surface, #13101c); border-left: 1px solid rgba(255,255,255,0.12);
            transform: translateX(100%); visibility: hidden; transition: transform 160ms ease, visibility 160ms; z-index: 5; }
        .iv-info.is-open { transform: none; visibility: visible; }
        .iv-has-info .iv-next-btn { right: 316px; }
        .iv-has-info .iv-image-wrapper { margin-right: 300px; }
        @media (prefers-reduced-motion: reduce) { .iv-info { transition: none; } }
    `;
    document.head.appendChild(styleEl);

    // Create Modal DOM dynamically
    function createModal() {
        if (el('image-viewer-modal')) return;

        const modal = document.createElement('div');
        modal.id = 'image-viewer-modal';
        modal.className = 'image-viewer-modal';
        modal.role = 'dialog';
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-label', 'Photo viewer');

        modal.innerHTML = `
            <div class="iv-top-bar">
                <div class="iv-filename" id="iv-filename-lbl">image.png</div>
                <button class="iv-tool-btn iv-info-btn" id="iv-btn-info" title="Info (I)" aria-controls="iv-info" aria-expanded="false">
                    <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 11v5m0-8h.01"/></svg>
                    Info
                </button>
                <button class="iv-close-btn" id="iv-btn-close" title="Close (Esc)" aria-label="Close">
                    <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                </button>
            </div>

            <div class="iv-main-container">
                <button class="iv-nav-btn iv-prev-btn" id="iv-btn-prev" title="Previous Image (Left Arrow)" aria-label="Previous image">
                    <svg viewBox="0 0 24 24" width="24" height="24" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>
                </button>

                <div class="iv-image-wrapper" id="iv-img-wrapper">
                    <img class="iv-image" id="iv-img-element" alt="Viewer Content" />
                </div>

                <button class="iv-nav-btn iv-next-btn" id="iv-btn-next" title="Next Image (Right Arrow)" aria-label="Next image">
                    <svg viewBox="0 0 24 24" width="24" height="24" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>
                </button>
                <aside class="iv-info" id="iv-info" aria-label="Photo details" inert><div id="iv-info-content"></div></aside>
            </div>

            <div class="iv-bottom-bar">
                <div class="iv-toolbar">
                    <button class="iv-tool-btn" id="iv-btn-zoomin" title="Zoom In (+)">
                        <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line><line x1="11" y1="8" x2="11" y2="14"></line><line x1="8" y1="11" x2="14" y2="11"></line></svg>
                        Zoom In
                    </button>
                    <button class="iv-tool-btn" id="iv-btn-zoomout" title="Zoom Out (-)">
                        <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line><line x1="8" y1="11" x2="14" y2="11"></line></svg>
                        Zoom Out
                    </button>
                    <button class="iv-tool-btn" id="iv-btn-zoomreset" title="Reset View">
                        <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"></path><path d="M9 21H3v-6"></path><path d="M21 3l-7 7"></path><path d="M3 21l7-7"></path></svg>
                        Reset
                    </button>

                    <div class="iv-divider"></div>

                    <button class="iv-tool-btn" id="iv-btn-slideshow" title="Toggle Auto Slideshow">
                        <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                        Slideshow
                    </button>

                    <button class="iv-tool-btn" id="iv-btn-open-editor" title="Open in Canvas Photo Editor">
                        <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
                        Edit Photo
                    </button>

                    <div class="iv-divider"></div>

                    <div class="iv-recognize-group">
                        <select id="iv-gallery" aria-label="Recognition gallery">
                            <option value="">Choose gallery</option>
                            <option value="amd">People</option>
                            <option value="gallery">Performers</option>
                            <option value="celebrities">Celebrities</option>
                        </select>
                        <button class="iv-tool-btn" id="iv-recognize">
                            <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
                            Recognize people
                        </button>
                        <label class="iv-indicator" title="Indicator size"><span class="iv-sr">Indicator size</span><svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="8" stroke-dasharray="3 3"/></svg><input id="iv-indicator-size" type="range" min="4" max="64" value="16"></label>
                    </div>

                    <div class="iv-divider"></div>

                    <div class="iv-ai-section">
                        <span class="iv-ai-badge">AI Core</span>
                        <button class="iv-ai-btn" id="iv-btn-ai-upscale" title="Real-ESRGAN AI Super-Resolution (4x)">Super-Res</button>
                        <button class="iv-ai-btn" id="iv-btn-ai-denoise" title="ImageMagick Median Denoise">Denoise</button>
                        <button class="iv-ai-btn" id="iv-btn-ai-edge" title="ImageMagick Edge Detection">Edge detect</button>
                    </div>
                </div>
                <div class="iv-stats-row"><span class="iv-stats" id="iv-stats-lbl">Image size: --x-- | Zoom: 100%</span><span id="iv-recognition-status" class="iv-stats" role="status" aria-live="polite"></span></div>
            </div>
        `;

        document.body.appendChild(modal);
        setupEventListeners();
    }

    // Attach modular events
    function setupEventListeners() {
        const modal = el('image-viewer-modal');
        const closeBtn = el('iv-btn-close');
        const prevBtn = el('iv-btn-prev');
        const nextBtn = el('iv-btn-next');
        const zoomInBtn = el('iv-btn-zoomin');
        const zoomOutBtn = el('iv-btn-zoomout');
        const zoomResetBtn = el('iv-btn-zoomreset');
        const slideshowBtn = el('iv-btn-slideshow');
        const editPhotoBtn = el('iv-btn-open-editor');
        const wrapper = el('iv-img-wrapper');
        const img = el('iv-img-element');
        const recognition = el('iv-recognize');
        const gallerySelect = el('iv-gallery');
        const recognitionStatus = el('iv-recognition-status');
        el('iv-btn-info').addEventListener('click', () => setInfoOpen(!infoOpen()));
        const viewport = wrapper.parentElement;
        const indicator = document.createElement('div');
        indicator.className = 'cursor-indicator';
        viewport.appendChild(indicator);
        const indicatorSize = el('iv-indicator-size');
        indicatorSize.value = window.appSettings.viewerIndicatorSize || 16;
        indicator.style.setProperty('--indicator-size', `${indicatorSize.value}px`);
        indicatorSize.addEventListener('input', () => {
            indicator.style.setProperty('--indicator-size', `${indicatorSize.value}px`);
            window.appSettings.viewerIndicatorSize = Number(indicatorSize.value);
            window.electronAPI.saveSettings(window.appSettings).catch(error => window.showToast(error.message));
        });
        viewport.addEventListener('pointermove', event => {
            const rect = viewport.getBoundingClientRect();
            indicator.style.left = `${event.clientX - rect.left}px`;
            indicator.style.top = `${event.clientY - rect.top}px`;
            indicator.style.display = 'block';
        });
        viewport.addEventListener('pointerleave', () => { indicator.style.display = 'none'; });
        recognition.addEventListener('click', async () => {
            const item = imagesInGrid[currentImageIndex]?.item;
            const gallery = item?.selectedPerson?.gallery || gallerySelect.value;
            if (!gallery) { recognitionStatus.textContent = 'Choose a gallery first.'; return; }
            const revision = loadRevision;
            recognition.disabled = true;
            recognitionStatus.textContent = 'Recognizing people…';
            try {
                if (!img.naturalWidth || !img.naturalHeight) throw new Error('Photo is not loaded');
                const ratio = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
                const canvas = document.createElement('canvas');
                canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
                canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
                canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
                const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
                if (!blob) throw new Error('Could not prepare photo for recognition');
                const result = await window.electronAPI.recognize(gallery, new Uint8Array(await blob.arrayBuffer()));
                if (revision !== loadRevision) return;
                const boxes = (result.faces || []).filter(face => face.best?.match &&
                    (!item.selectedPerson || face.best.identity === item.selectedPerson.name)).map(face =>
                        window.PhotoFraming.mapBox(face.bbox, { width: canvas.width, height: canvas.height },
                            { width: img.naturalWidth, height: img.naturalHeight }));
                item.recognizedBoxes = boxes;
                recognitionStatus.textContent = boxes.length ? `${boxes.length} people recognized.` : 'No people recognized.';
                if (boxes.length) frameBoxes(boxes);
            } catch (error) {
                if (revision === loadRevision) recognitionStatus.textContent = `Recognition failed: ${error.message}. Retry.`;
            } finally { recognition.disabled = false; }
        });

        const aiUpscale = el('iv-btn-ai-upscale');
        const aiDenoise = el('iv-btn-ai-denoise');
        const aiEdge = el('iv-btn-ai-edge');

        // AI enhancement cache: originalPath -> enhancedPath
        const _enhancedCache = new Map();

        async function runEnhancement(button, ipcFn, args, successLabel) {
            const currentObj = imagesInGrid[currentImageIndex];
            const item = currentObj ? currentObj.item : null;
            if (!item || !ipcFn) return;
            const revision = loadRevision;

            // Toggle revert if already applied!
            if (button.classList.contains('applied')) {
                img.src = window.sanitizePath(item.path);
                img.onload = () => {
                    clearAiVisuals();
                    updateTransform();
                    if (window.showToast) window.showToast(`Reverted ${successLabel} to original`, 'info');
                };
                return;
            }

            const originalPath = item.path;
            const cacheKey = `${originalPath}:${button.id}`;

            if (_enhancedCache.has(cacheKey)) {
                img.src = window.sanitizePath(_enhancedCache.get(cacheKey));
                img.onload = () => {
                    clearAiVisuals();
                    button.classList.add('applied');
                    button.style.boxShadow = '0 0 14px rgba(176, 124, 255, 0.8)';
                    button.style.background = 'rgba(176, 124, 255, 0.35)';
                    button.style.borderColor = 'var(--vault-accent, #B07CFF)';
                    _activeAiBtn = button;
                    updateTransform();
                    if (window.showToast) window.showToast(`Applied cached ${successLabel} ✓`, 'success');
                };
                return;
            }

            button.classList.add('processing');
            if (window.showToast) window.showToast(`${successLabel}… processing in background`, 'info');

            try {
                const result = await ipcFn(...args);
                button.classList.remove('processing');
                if (revision !== loadRevision) return;

                if (result && result.success && result.path) {
                    _enhancedCache.set(cacheKey, result.path);
                    img.src = window.sanitizePath(result.path);
                    img.onload = () => {
                        if (revision !== loadRevision) return;
                        clearAiVisuals();
                        button.classList.add('applied');
                        button.style.boxShadow = '0 0 14px rgba(176, 124, 255, 0.8)';
                        button.style.background = 'rgba(176, 124, 255, 0.35)';
                        button.style.borderColor = 'var(--vault-accent, #B07CFF)';
                        _activeAiBtn = button;
                        updateTransform();
                        if (window.showToast) window.showToast(`${successLabel} complete! ✓`, 'success');
                    };
                } else {
                    if (window.showToast) window.showToast(`${successLabel} failed: ${result?.error || 'Unknown'}`, 'error');
                }
            } catch (e) {
                button.classList.remove('processing');
                if (window.showToast) window.showToast(`${successLabel} error: ${e.message}`, 'error');
            }
        }

        if (aiUpscale) {
            aiUpscale.addEventListener('click', () => {
                const item = imagesInGrid[currentImageIndex]?.item;
                if (!item || !window.electronAPI?.enhanceImageRealESRGAN) return;
                runEnhancement(aiUpscale, window.electronAPI.enhanceImageRealESRGAN, [item.path], 'Real-ESRGAN 4x');
            });
        }
        if (aiDenoise) {
            aiDenoise.addEventListener('click', () => {
                const item = imagesInGrid[currentImageIndex]?.item;
                if (!item || !window.electronAPI?.enhanceImageMagick) return;
                runEnhancement(aiDenoise, window.electronAPI.enhanceImageMagick, [item.path, 'denoise'], 'Denoise');
            });
        }
        if (aiEdge) {
            aiEdge.addEventListener('click', () => {
                const item = imagesInGrid[currentImageIndex]?.item;
                if (!item || !window.electronAPI?.enhanceImageMagick) return;
                runEnhancement(aiEdge, window.electronAPI.enhanceImageMagick, [item.path, 'edge'], 'Edge detect');
            });
        }

        // Bridge to Photo Editor
        if (editPhotoBtn) {
            editPhotoBtn.addEventListener('click', () => {
                const currentObj = imagesInGrid[currentImageIndex];
                if (!currentObj || !currentObj.item) return;
                closeModal();
                if (typeof window.openPhotoEditor === 'function') {
                    const allPhotos = imagesInGrid.map(i => i.item);
                    window.openPhotoEditor(currentObj.item, allPhotos);
                }
            });
        }

        // Slideshow
        if (slideshowBtn) {
            slideshowBtn.addEventListener('click', () => {
                if (slideshowTimer) {
                    clearInterval(slideshowTimer);
                    slideshowTimer = null;
                    slideshowBtn.classList.remove('active');
                    if (window.showToast) window.showToast('Slideshow stopped', 'info');
                } else {
                    slideshowBtn.classList.add('active');
                    if (window.showToast) window.showToast('Slideshow started (3.5s per image)', 'info');
                    slideshowTimer = setInterval(() => {
                        navigateImage(1);
                    }, 3500);
                }
            });
        }

        // Close logic
        const closeModal = () => {
            if (slideshowTimer) {
                clearInterval(slideshowTimer);
                slideshowTimer = null;
                if (slideshowBtn) slideshowBtn.classList.remove('active');
            }
            modal.classList.remove('active');
            modal.style.display = 'none';
            window.setPhotosBackgroundInert(false);
            window.removeEventListener('keydown', handleKeydown);
            if (returnFocus && returnFocus.isConnected) returnFocus.focus();
        };

        if (closeBtn) closeBtn.addEventListener('click', closeModal);

        // Grid Cycling
        if (prevBtn) prevBtn.addEventListener('click', (e) => { e.stopPropagation(); navigateImage(-1); });
        if (nextBtn) nextBtn.addEventListener('click', (e) => { e.stopPropagation(); navigateImage(1); });

        // Zoom logic
        if (zoomInBtn) zoomInBtn.addEventListener('click', () => adjustZoom(0.2));
        if (zoomOutBtn) zoomOutBtn.addEventListener('click', () => adjustZoom(-0.2));
        if (zoomResetBtn) zoomResetBtn.addEventListener('click', () => resetView());

        // Pan/Drag functionality
        if (wrapper) {
            wrapper.addEventListener('pointerdown', (e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                viewRevision++;
                isDragging = true;
                wrapper.setPointerCapture(e.pointerId);
                startX = e.clientX - translateX;
                startY = e.clientY - translateY;
            });
        }

        window.addEventListener('pointermove', (e) => {
            if (!isDragging) return;
            translateX = e.clientX - startX;
            translateY = e.clientY - startY;
            updateTransform();
        });

        window.addEventListener('pointerup', () => {
            isDragging = false;
        });
        window.addEventListener('pointercancel', () => { isDragging = false; });

        // Mouse Wheel Zoom
        if (modal) {
            el('iv-img-wrapper').parentElement.addEventListener('wheel', (e) => {
                e.preventDefault();
                const rect = el('iv-img-wrapper').parentElement.getBoundingClientRect();
                zoomAt(e.deltaY > 0 ? 1 / 1.15 : 1.15, e.clientX - rect.left - rect.width / 2, e.clientY - rect.top - rect.height / 2);
            }, { passive: false });
        }
    }

    function updateTransform() {
        const wrapper = el('iv-img-wrapper');
        const img = el('iv-img-element');
        const stats = el('iv-stats-lbl');

        if (!wrapper || !img) return;

        wrapper.style.transform = `translate(${translateX}px, ${translateY}px) scale(${scale})`;

        if (stats) {
            const nw = img.naturalWidth || 0;
            const nh = img.naturalHeight || 0;
            stats.innerText = window.photoLocale() === 'fr-CA'
                ? `Dimensions : ${nw} × ${nh} | Zoom : ${Math.round(scale * 100)} % | Image ${currentImageIndex + 1} sur ${imagesInGrid.length}`
                : `Image size: ${nw}x${nh} | Zoom: ${Math.round(scale * 100)}% | Image ${currentImageIndex + 1} of ${imagesInGrid.length}`;
        }
    }

    function adjustZoom(delta) {
        viewRevision++;
        scale = Math.max(0.01, Math.min(100, scale + delta));
        updateTransform();
    }

    function zoomAt(factor, x, y) {
        viewRevision++;
        const next = window.PhotoFraming.zoomAt({ scale, x: translateX, y: translateY }, { x, y }, scale * factor);
        scale = next.scale; translateX = next.x; translateY = next.y;
        updateTransform();
    }

    function resetView() {
        viewRevision++;
        scale = 1;
        translateX = 0;
        translateY = 0;
        updateTransform();
    }

    function frameBoxes(boxes) {
        const img = el('iv-img-element');
        const wrapper = el('iv-img-wrapper');
        const viewport = wrapper.parentElement;
        if (!img.naturalWidth || !img.naturalHeight || !boxes.length) return;
        const area = viewport.getBoundingClientRect();
        const baseWidth = img.offsetWidth;
        if (!baseWidth) return;
        const frame = window.PhotoFraming.frameImage(
            { width: img.naturalWidth, height: img.naturalHeight },
            { width: area.width, height: area.height }, boxes);
        scale = Math.min(100, frame.scale * img.naturalWidth / baseWidth);
        const actual = scale * baseWidth / img.naturalWidth;
        const centerX = (area.width / 2 - frame.x) / frame.scale;
        const centerY = (area.height / 2 - frame.y) / frame.scale;
        translateX = (img.naturalWidth / 2 - centerX) * actual;
        translateY = (img.naturalHeight / 2 - centerY) * actual;
        updateTransform();
    }

    // ── Info panel (plan phase 2): date and where it came from, camera, lens, exposure, size, place, people ──
    const infoOpen = () => !!window.appSettings.viewerInfoOpen;
    function setInfoOpen(open) {
        window.appSettings.viewerInfoOpen = open;
        window.electronAPI.saveSettings(window.appSettings).catch(error => window.showToast(error.message));
        syncInfo();
        if (open) renderViewerInfo();
    }
    function syncInfo() {
        const panel = el('iv-info');
        if (!panel) return;
        panel.classList.toggle('is-open', infoOpen());
        panel.inert = !infoOpen();
        el('iv-btn-info').classList.toggle('is-on', infoOpen());
        el('iv-btn-info').setAttribute('aria-expanded', String(infoOpen()));
        el('image-viewer-modal').classList.toggle('iv-has-info', infoOpen());
    }
    async function renderViewerInfo() {
        const box = el('iv-info-content');
        const current = imagesInGrid[currentImageIndex];
        if (!box || !current || !infoOpen()) return;
        const item = current.item;
        const revision = loadRevision;
        const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const head = `<div class="pl-info__name">${esc(item.name || String(item.path || '').split(/[\\/]/).pop())}</div>`;
        box.innerHTML = `${head}<div class="pl-info__empty">Loading…</div>`;
        let d = { ...item }, note = '';
        if (window.photosLibraryState?.offline) note = 'Catalog offline: file date only.';
        else {
            try { d = await window.photoDetails(item); }
            catch (error) { note = `Details unavailable: ${error.message}`; }
        }
        if (revision !== loadRevision) return;
        const names = [...new Set((d.people || []).map(p => p.name || (p.identity_id ? `#${p.identity_id}` : '')).filter(Boolean))];
        if (!names.length && item.selectedPerson?.name) names.push(item.selectedPerson.name);
        box.innerHTML = `${head}${window.photoInfoRows(d)}
            <div class="pl-info__head">People</div>
            ${names.length ? names.map(n => `<div class="pl-info__person"><span>${esc(n)}</span></div>`).join('') : '<div class="pl-info__empty">Nobody recognised.</div>'}
            ${note ? `<div class="pl-info__empty">${esc(note)}</div>` : ''}`;
    }

    function navigateImage(direction) {
        if (!imagesInGrid.length) return;
        let newIndex = (currentImageIndex + direction + imagesInGrid.length) % imagesInGrid.length;
        loadImage(imagesInGrid[newIndex].item, newIndex);
    }

    function handleKeydown(e) {
        const modal = el('image-viewer-modal');
        if (!modal || !modal.classList.contains('active')) return;

        if (e.key === 'Tab') {
            const controls = [...modal.querySelectorAll('button:not(:disabled), select:not(:disabled), input:not(:disabled)')]
                .filter(control => control.getClientRects().length);
            if (!controls.length) return;
            if (e.shiftKey && document.activeElement === controls[0]) { e.preventDefault(); controls.at(-1).focus(); }
            else if (!e.shiftKey && document.activeElement === controls.at(-1)) { e.preventDefault(); controls[0].focus(); }
        } else if (e.key === 'Escape') {
            const closeBtn = el('iv-btn-close');
            if (closeBtn) closeBtn.click();
        } else if (e.key === 'ArrowLeft') {
            navigateImage(-1);
        } else if (e.key === 'ArrowRight') {
            navigateImage(1);
        } else if (e.code === 'Space') {
            e.preventDefault();
            const ssBtn = el('iv-btn-slideshow');
            if (ssBtn) ssBtn.click();
        } else if (e.key === '+' || e.key === '=') {
            adjustZoom(0.2);
        } else if (e.key === '-') {
            adjustZoom(-0.2);
        } else if (e.key === '0') {
            resetView();
        } else if ((e.key === 'i' || e.key === 'I') && !e.ctrlKey && !e.altKey && !e.metaKey &&
            !['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) {
            setInfoOpen(!infoOpen());
        }
    }

    // Load active image
    function loadImage(item, index) {
        const revision = ++loadRevision;
        currentImageIndex = index;
        const img = el('iv-img-element');
        const filename = el('iv-filename-lbl');

        if (!img || !filename) return;

        filename.innerText = item.name || 'image';
        el('iv-gallery').value = item.selectedPerson?.gallery || '';
        el('iv-recognition-status').textContent = '';
        clearAiVisuals();

        img.style.opacity = '0';
        img.src = window.sanitizePath(item.path);
        renderViewerInfo();

        img.onload = async () => {
            img.style.opacity = '1';
            resetView();
            const initialView = viewRevision;
            try {
                const boxes = await window.photoBoxes(item);
                if (revision === loadRevision && initialView === viewRevision) frameBoxes(boxes);
            } catch (error) {
                if (revision === loadRevision) el('iv-recognition-status').textContent = `People unavailable: ${error.message}. Retry recognition.`;
            }
        };

        let fallbackAttempted = false;
        img.onerror = async () => {
            if (!fallbackAttempted) {
                fallbackAttempted = true;
                try {
                    const converted = await window.electronAPI.convertedPhoto(item.path);
                    if (revision === loadRevision) img.src = converted;
                    return;
                } catch (error) {
                    if (revision === loadRevision && window.showToast) window.showToast(`Failed to load image: ${error.message}`, 'error');
                }
            }
            if (revision === loadRevision) filename.innerText = 'Error loading: ' + (item.name || 'image');
        };
    }

    // Global hook to open image viewer
    window.openImageViewer = function (selectedIndex, customList) {
        createModal();
        const modal = el('image-viewer-modal');

        // Build list of image items
        imagesInGrid = [];
        if (Array.isArray(customList) && customList.length) {
            customList.forEach((item, idx) => {
                if (item && (item.type === 'image' || isImageFilename(item.path || item.name))) {
                    imagesInGrid.push({ item, index: idx });
                }
            });
        } else if (window.displayedItems) {
            window.displayedItems.forEach((item, idx) => {
                if (item.type === 'image') {
                    imagesInGrid.push({ item, index: idx });
                }
            });
        }

        if (!imagesInGrid.length) {
            if (window.showToast) window.showToast('No images available to view', 'info');
            return;
        }

        let targetIndex = 0;
        if (typeof selectedIndex === 'number' && selectedIndex >= 0 && selectedIndex < imagesInGrid.length) {
            targetIndex = selectedIndex;
        } else if (typeof selectedIndex === 'object' && selectedIndex && selectedIndex.path) {
            const found = imagesInGrid.findIndex(i => i.item.path === selectedIndex.path);
            if (found !== -1) targetIndex = found;
        }

        modal.style.display = 'flex';
        modal.offsetHeight;
        modal.classList.add('active');

        returnFocus = document.activeElement;
        window.setPhotosBackgroundInert(true);
        syncInfo();
        // SFW: no recognition against the NSFW galleries (src/sfw.js refuses them too)
        el('iv-gallery').querySelectorAll('option[value="amd"], option[value="gallery"]').forEach(option => {
            option.hidden = option.disabled = window.photosSfw();
        });
        loadImage(imagesInGrid[targetIndex].item, targetIndex);
        el('iv-btn-close').focus();
        window.addEventListener('keydown', handleKeydown);
    };

    function isImageFilename(filename) {
        if (!filename) return false;
        return /\.(jpg|jpeg|png|gif|webp|bmp|heic|heif|avif|tiff|tif)$/i.test(filename);
    }
})();
