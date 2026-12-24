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
    const VIEWED_MS = 2000;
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
        /* 0.6.0 (michael, Tue 15 Dec 2026): the photo gets the whole window. Controls live in a slim vertical rail on
           the left that shows when the pointer moves and fades after a moment of stillness; less common actions sit
           behind More. Portrait first: nothing spans the width. */
        .image-viewer-modal {
            position: fixed; inset: 0; z-index: 99999; display: none; overflow: hidden;
            background: var(--ui-canvas); color: var(--ui-text); font-family: var(--font-body, system-ui, sans-serif);
            user-select: none; opacity: 0; transition: opacity .2s cubic-bezier(.16, 1, .3, 1); -webkit-app-region: no-drag;
        }
        .image-viewer-modal.active { opacity: 1; display: block; }
        .iv-main-container { position: absolute; inset: 0; overflow: hidden; }
        /* The pan surface is the whole stage, not the picture's box: drag anywhere. */
        .iv-image-wrapper {
            position: absolute; inset: 0; z-index: 1; display: flex; align-items: center; justify-content: center;
            cursor: grab; touch-action: none; transition: transform .1s ease-out;
        }
        .iv-image-wrapper.is-panning { cursor: grabbing; transition: none; }
        .iv-image { max-width: 100%; max-height: 100%; object-fit: contain; pointer-events: none; transition: opacity .15s ease; }
        .iv-has-info .iv-image-wrapper { right: 300px; }

        .iv-chrome { transition: opacity .25s ease, transform .25s ease; }
        .image-viewer-modal:not(.iv-ui) .iv-chrome:not(:focus-within):not(:hover) { opacity: 0; }
        .image-viewer-modal.iv-panning .iv-chrome { opacity: 0; pointer-events: none; }

        .iv-rail {
            position: absolute; z-index: 20; left: 6px; top: 50%; transform: translateY(-50%); max-height: calc(100% - 12px);
            display: flex; flex-direction: column; align-items: center; padding: 4px 0; overflow-y: auto; scrollbar-width: none;
            background: var(--ui-overlay); border: 1px solid var(--ui-border); border-radius: 10px;
            backdrop-filter: blur(12px); box-shadow: 0 6px 22px var(--ui-shadow);
        }
        .image-viewer-modal:not(.iv-ui) .iv-rail:not(:focus-within):not(:hover) { transform: translate(-12px, -50%); }
        .iv-rail .rail-btn.active, .iv-rail .rail-btn.is-on { color: var(--vault-accent, #B07CFF); }
        .iv-rail .rail-btn.active::before { background: var(--ui-selected); }

        .iv-more {
            position: absolute; z-index: 21; left: 52px; top: 50%; transform: translateY(-50%); width: 236px;
            display: none; flex-direction: column; gap: 6px; padding: 10px;
            background: var(--ui-raised); border: 1px solid var(--ui-border); border-radius: 10px;
            backdrop-filter: blur(12px); box-shadow: 0 6px 22px var(--ui-shadow);
        }
        .iv-more.is-open { display: flex; }
        .iv-more h4 { margin: 4px 0 0; color: var(--vault-slate); font: 600 10px var(--font-mono); letter-spacing: .08em; text-transform: uppercase; }
        .iv-more select, .iv-more .iv-tool-btn, .iv-more .iv-ai-btn {
            min-height: 26px; width: 100%; border: 1px solid var(--vault-border-strong); border-radius: 6px;
            padding: 0 10px; background: transparent; color: var(--ui-text); font: 600 10px var(--font-mono); letter-spacing: .05em;
            text-transform: uppercase; text-align: left; display: flex; align-items: center; gap: 8px; cursor: pointer;
        }
        .iv-more select { background: var(--vault-console-raised); }
        .iv-more .iv-tool-btn:hover, .iv-more .iv-ai-btn:hover { background: var(--vault-console-raised); }
        .iv-more .iv-ai-btn { color: var(--ai-text); background: var(--ai-tint); border-color: var(--ai-border); position: relative; }
        .iv-ai-btn.processing { opacity: .5; pointer-events: none; cursor: wait; }
        .iv-ai-btn.processing::after {
            content: ''; position: absolute; top: 50%; right: 10px; width: 10px; height: 10px; margin-top: -5px;
            border: 2px solid var(--ui-border-strong); border-top-color: var(--ui-accent); border-radius: 50%; animation: iv-spin .8s linear infinite;
        }
        @keyframes iv-spin { to { transform: rotate(360deg); } }

        .iv-nav-btn {
            position: absolute; z-index: 15; top: 50%; transform: translateY(-50%); width: 28px; height: 64px; padding: 0;
            display: flex; align-items: center; justify-content: center; border: 0; border-radius: 8px;
            background: var(--ui-overlay); color: var(--ui-text); cursor: pointer; box-shadow: 0 1px 6px var(--ui-shadow);
        }
        .iv-nav-btn:hover { background: var(--vault-accent); color: var(--vt-primary, #0b0813); }
        .iv-prev-btn { left: 54px; }
        .iv-next-btn { right: 6px; }
        .iv-has-info .iv-next-btn { right: 306px; }

        .iv-caption {
            position: absolute; z-index: 20; left: 54px; bottom: 6px; max-width: calc(100% - 116px); border: 1px solid var(--ui-border);
            display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; padding: 3px 10px; border-radius: 6px;
            background: var(--ui-overlay); backdrop-filter: blur(8px);
        }
        .iv-filename {
            max-width: 40vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
            color: var(--vault-accent, #B07CFF); font: 700 11px var(--font-mono, monospace); letter-spacing: .03em;
        }
        .iv-stats { font: 10px var(--font-mono, monospace); color: var(--ui-muted); }
        #iv-recognition-status:empty { display: none; }
        #iv-recognition-status { color: var(--ui-text); }

        .iv-info { position: absolute; z-index: 5; top: 0; right: 0; bottom: 0; width: 300px; padding: calc(var(--title-bar-h, 32px) + 8px) 12px 12px;
            box-sizing: border-box; overflow-y: auto; background: var(--vault-console-surface, #13101c); border-left: 1px solid var(--ui-border);
            transform: translateX(100%); visibility: hidden; transition: transform 160ms ease, visibility 160ms; }
        .iv-info.is-open { transform: none; visibility: visible; }
        @media (prefers-reduced-motion: reduce) { .iv-info, .iv-chrome, .iv-image-wrapper { transition: none; } }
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
            <div class="iv-main-container">
                <div class="iv-image-wrapper" id="iv-img-wrapper">
                    <img class="iv-image" id="iv-img-element" alt="Viewer Content" />
                </div>
                <button class="iv-nav-btn iv-prev-btn iv-chrome" id="iv-btn-prev" title="Previous (Left arrow)" aria-label="Previous image"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg></button>
                <button class="iv-nav-btn iv-next-btn iv-chrome" id="iv-btn-next" title="Next (Right arrow)" aria-label="Next image"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg></button>
                <aside class="iv-info" id="iv-info" aria-label="Photo details" inert><div id="iv-info-content"></div></aside>
            </div>
            <nav class="iv-rail iv-chrome" aria-label="Viewer">
                <button class="rail-btn" id="iv-btn-close" title="Close (Esc)" aria-label="Close"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5"/><path d="m12 19-7-7 7-7"/></svg></button>
                <button class="rail-btn" id="iv-btn-info" title="Info (I)" aria-label="Info" aria-controls="iv-info" aria-expanded="false"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 11v5m0-8h.01"/></svg></button>
                <span class="rail-divider" aria-hidden="true"></span>
                <button class="rail-btn" id="iv-btn-zoomin" title="Zoom In (+)" aria-label="Zoom In"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/><path d="M11 8v6"/><path d="M8 11h6"/></svg></button>
                <button class="rail-btn" id="iv-btn-zoomout" title="Zoom Out (-)" aria-label="Zoom Out"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/><path d="M8 11h6"/></svg></button>
                <button class="rail-btn" id="iv-btn-zoomreset" title="Fit (0)" aria-label="Fit"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg></button>
                <span class="rail-divider" aria-hidden="true"></span>
                <button class="rail-btn" id="iv-btn-slideshow" title="Slideshow (Space)" aria-label="Slideshow" aria-pressed="false"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 3 20 12 6 21 6 3"/></svg></button>
                <button class="rail-btn" id="iv-btn-open-editor" title="Edit Photo" aria-label="Edit Photo"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg></button>
                <button class="rail-btn" id="iv-btn-more" title="More" aria-label="More" aria-controls="iv-more" aria-expanded="false"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></svg></button>
            </nav>
            <div class="iv-more" id="iv-more" role="group" aria-label="More">
                <button class="iv-tool-btn" id="iv-similar">More like this</button>
                <h4>Recognize people</h4>
                <select id="iv-gallery" aria-label="Recognition gallery">
                    <option value="">Choose gallery</option>
                    <option value="amd">People</option>
                    <option value="gallery">Performers</option>
                    <option value="celebrities">Celebrities</option>
                </select>
                <button class="iv-tool-btn" id="iv-recognize">Recognize people</button>
                <h4>AI</h4>
                <button class="iv-ai-btn" id="iv-btn-ai-upscale" title="Real-ESRGAN AI Super-Resolution (4x)">Super-Res</button>
                <button class="iv-ai-btn" id="iv-btn-ai-denoise" title="ImageMagick Median Denoise">Denoise</button>
                <button class="iv-ai-btn" id="iv-btn-ai-edge" title="ImageMagick Edge Detection">Edge detect</button>
            </div>
            <div class="iv-caption iv-chrome">
                <span class="iv-filename" id="iv-filename-lbl">image.png</span>
                <span class="iv-stats" id="iv-stats-lbl">Image size: --x-- | Zoom: 100%</span>
                <span id="iv-recognition-status" class="iv-stats" role="status" aria-live="polite"></span>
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
        const setIndicator = () => indicator.style.setProperty('--indicator-size', `${window.markerSize('viewerIndicatorSize')}px`);
        setIndicator();
        window.addEventListener('photos-marker-size', setIndicator);

        // Chrome (rail, arrows, caption) shows while the pointer moves and fades after IDLE_MS of stillness; it stays
        // while hovered or focused, and while More is open.
        const moreBtn = el('iv-btn-more');
        const more = el('iv-more');
        let idleTimer = null;
        const IDLE_MS = 1800;
        const showChrome = () => {
            modal.classList.add('iv-ui');
            clearTimeout(idleTimer);
            idleTimer = setTimeout(() => { if (!more.classList.contains('is-open')) modal.classList.remove('iv-ui'); }, IDLE_MS);
        };
        window.photoViewerShowChrome = showChrome;
        modal.addEventListener('pointermove', event => { if (!isDragging && event.pointerType !== 'touch') showChrome(); });
        modal.addEventListener('focusin', showChrome);
        const setMoreOpen = open => {
            more.classList.toggle('is-open', open);
            moreBtn.setAttribute('aria-expanded', String(open));
            if (open) { showChrome(); more.querySelector('select, button')?.focus(); }
            else showChrome();
        };
        moreBtn.addEventListener('click', () => setMoreOpen(!more.classList.contains('is-open')));
        modal.addEventListener('pointerdown', event => {
            if (more.classList.contains('is-open') && !event.target.closest('#iv-more, #iv-btn-more')) setMoreOpen(false);
        });
        more.addEventListener('keydown', event => {
            if (event.key === 'Escape') { event.stopPropagation(); setMoreOpen(false); moreBtn.focus(); }
        });
        window.photoViewerCloseMore = () => setMoreOpen(false);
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
                    slideshowBtn.setAttribute('aria-pressed', 'false');
                    if (window.showToast) window.showToast('Slideshow stopped', 'info');
                } else {
                    slideshowBtn.classList.add('active');
                    slideshowBtn.setAttribute('aria-pressed', 'true');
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
                if (slideshowBtn) { slideshowBtn.classList.remove('active'); slideshowBtn.setAttribute('aria-pressed', 'false'); }
            }
            window.photoViewerCloseMore();
            modal.classList.remove('active');
            window.electronAPI?.setOverlay?.('panel');
            modal.style.display = 'none';
            window.setPhotosBackgroundInert(false);
            window.removeEventListener('keydown', handleKeydown);
            if (returnFocus && returnFocus.isConnected) returnFocus.focus();
        };

        if (closeBtn) closeBtn.addEventListener('click', closeModal);
        el('iv-similar').addEventListener('click', () => {
            const item = imagesInGrid[currentImageIndex]?.item;
            closeModal();
            if (item) window.photosMoreLikeThis(item);
        });

        // Grid Cycling
        if (prevBtn) prevBtn.addEventListener('click', (e) => { e.stopPropagation(); navigateImage(-1); });
        if (nextBtn) nextBtn.addEventListener('click', (e) => { e.stopPropagation(); navigateImage(1); });

        // Zoom logic
        if (zoomInBtn) zoomInBtn.addEventListener('click', () => adjustZoom(0.2));
        if (zoomOutBtn) zoomOutBtn.addEventListener('click', () => adjustZoom(-0.2));
        if (zoomResetBtn) zoomResetBtn.addEventListener('click', () => resetView());

        // Pan: the wrapper fills the stage, so a drag works anywhere on it (0.5.0 only took the picture's middle half).
        if (wrapper) {
            wrapper.addEventListener('pointerdown', (e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                viewRevision++;
                isDragging = true;
                wrapper.setPointerCapture(e.pointerId);
                wrapper.classList.add('is-panning');
                modal.classList.add('iv-panning');
                startX = e.clientX - translateX;
                startY = e.clientY - translateY;
            });
            wrapper.addEventListener('dblclick', (e) => {
                const rect = wrapper.parentElement.getBoundingClientRect();
                const actual = img.naturalWidth && img.offsetWidth ? img.naturalWidth / img.offsetWidth : 1;
                if (Math.abs(scale - 1) > 0.01 || actual <= 1.01) resetView();
                else zoomAt(actual / scale, e.clientX - rect.left - rect.width / 2, e.clientY - rect.top - rect.height / 2);
            });
        }

        window.addEventListener('pointermove', (e) => {
            if (!isDragging) return;
            translateX = e.clientX - startX;
            translateY = e.clientY - startY;
            updateTransform();
        });

        const endPan = () => {
            if (!isDragging) return;
            isDragging = false;
            wrapper.classList.remove('is-panning');
            modal.classList.remove('iv-panning');
        };
        window.addEventListener('pointerup', endPan);
        window.addEventListener('pointercancel', endPan);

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
        scale = Math.max(0.01, Math.min(window.PhotoFraming.MAX_ZOOM, scale + delta));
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
        scale = Math.min(window.PhotoFraming.MAX_ZOOM, frame.scale * img.naturalWidth / baseWidth);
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
        // looked at, not flicked past (src/taste.js)
        setTimeout(() => {
            if (revision === loadRevision && el('image-viewer-modal').style.display !== 'none') {
                window.electronAPI.photoViewed({ path: item.path, vw_id: item.vw_id, taken: item.taken })
                    .catch(error => console.error('View not kept:', error.message));
            }
        }, VIEWED_MS);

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
        window.electronAPI?.setOverlay?.('canvas');

        returnFocus = document.activeElement;
        window.setPhotosBackgroundInert(true);
        syncInfo();
        // SFW: no recognition against the NSFW galleries (src/sfw.js refuses them too)
        el('iv-gallery').querySelectorAll('option[value="amd"], option[value="gallery"]').forEach(option => {
            option.hidden = option.disabled = window.photosSfw();
        });
        loadImage(imagesInGrid[targetIndex].item, targetIndex);
        el('iv-btn-close').focus();
        if (window.photoViewerShowChrome) window.photoViewerShowChrome();
        window.addEventListener('keydown', handleKeydown);
    };

    function isImageFilename(filename) {
        if (!filename) return false;
        return /\.(jpg|jpeg|png|gif|webp|bmp|heic|heif|avif|tiff|tif)$/i.test(filename);
    }
})();
