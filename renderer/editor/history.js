'use strict';

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.VaultEditor = root.VaultEditor || {};
        root.VaultEditor.History = factory();
    }
})(typeof window !== 'undefined' ? window : globalThis, function () {
    const DEFAULT_HISTORY_MAX = 100;
    const DEFAULT_MAX_BYTES = 1024 * 1024 * 1024;

    /** Every distinct array buffer reachable from a snapshot. */
    function collectBuffers(value, seen, visited = new Set()) {
        if (!value || typeof value !== 'object' || visited.has(value)) return;
        visited.add(value);
        if (ArrayBuffer.isView(value)) { seen.add(value.buffer); return; }
        for (const child of Array.isArray(value) ? value : Object.values(value)) collectBuffers(child, seen, visited);
    }

    class EditorHistory {
        /**
         * `cloneStateFn(state, previous)` copies a state; it may share with `previous`, the neighbouring snapshot,
         * whatever did not change, because snapshots are never written to.
         */
        constructor(maxSteps = DEFAULT_HISTORY_MAX,
            cloneStateFn = (s, previous) => (s && typeof s.clone === 'function' ? s.clone(previous) : structuredClone(s)),
            maxBytes = DEFAULT_MAX_BYTES) {
            this.maxSteps = Math.max(1, maxSteps);
            this.maxBytes = maxBytes;
            this.cloneState = cloneStateFn;
            this.undoStack = [];
            this.redoStack = [];
            this.nextSnapshotId = 1;
            this.snapshotId = 0;
            this.contentId = 0;
            this.savedId = 0;
            this.stepLabel = 'Open';
        }

        _entry(state, neighbour) {
            return {
                id: this.snapshotId,
                contentId: this.contentId,
                label: this.stepLabel,
                state: this.cloneState(state, neighbour ? neighbour.state : null),
            };
        }

        _restore(entry) {
            this.snapshotId = entry.id;
            this.contentId = entry.contentId;
            this.stepLabel = entry.label;
            return this.cloneState(entry.state);
        }

        /** Bytes held by the snapshots, each shared array counted once. */
        byteSize() {
            const buffers = new Set();
            for (const entry of [...this.undoStack, ...this.redoStack]) collectBuffers(entry.state, buffers);
            let total = 0;
            for (const buffer of buffers) total += buffer.byteLength;
            return total;
        }

        reset(initialLabel = 'Open') {
            this.undoStack = [];
            this.redoStack = [];
            this.snapshotId = this.contentId = this.savedId = this.nextSnapshotId++;
            this.stepLabel = initialLabel;
        }

        isDirty() {
            return this.contentId !== this.savedId;
        }

        markSaved() {
            this.savedId = this.contentId;
        }

        canUndo() {
            return this.undoStack.length > 0;
        }

        canRedo() {
            return this.redoStack.length > 0;
        }

        /**
         * Record current state BEFORE mutating the document, drop redo branch,
         * and advance current step label. `content: false` is a step that leaves nothing to save (a selection).
         */
        push(currentState, label = 'Edit', { content = true } = {}) {
            this.redoStack = [];
            this.undoStack.push(this._entry(currentState, this.undoStack.at(-1)));
            while (this.undoStack.length > this.maxSteps || (this.undoStack.length > 1 && this.byteSize() > this.maxBytes)) {
                this.undoStack.shift();
            }
            this.snapshotId = this.nextSnapshotId++;
            if (content) this.contentId = this.snapshotId;
            this.stepLabel = label;
        }

        /**
         * Discard the most recent `push()` when a gesture was cancelled / too small.
         */
        dropLast() {
            const last = this.undoStack.pop();
            return last ? this._restore(last) : null;
        }

        undo(currentState) {
            if (!this.undoStack.length) return null;
            const prev = this.undoStack.pop();
            this.redoStack.push(this._entry(currentState, prev));
            return this._restore(prev);
        }

        redo(currentState) {
            if (!this.redoStack.length) return null;
            const next = this.redoStack.pop();
            this.undoStack.push(this._entry(currentState, next));
            return this._restore(next);
        }

        /**
         * Jump directly to step index in `[...undoStack, current, ...redoStack.reversed]`.
         */
        goTo(index, currentState) {
            let working = currentState;
            while (index < this.undoStack.length && this.undoStack.length) {
                working = this.undo(working);
            }
            while (index > this.undoStack.length && this.redoStack.length) {
                working = this.redo(working);
            }
            return working;
        }

        steps() {
            return [
                ...this.undoStack.map(s => ({ id: s.id, label: s.label, current: false, future: false })),
                { id: this.snapshotId, label: this.stepLabel, current: true, future: false },
                ...[...this.redoStack].reverse().map(s => ({ id: s.id, label: s.label, current: false, future: true })),
            ];
        }
    }

    return {
        DEFAULT_HISTORY_MAX,
        DEFAULT_MAX_BYTES,
        EditorHistory,
    };
});
