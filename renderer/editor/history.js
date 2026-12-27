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

    class EditorHistory {
        constructor(maxSteps = DEFAULT_HISTORY_MAX, cloneStateFn = s => (s && typeof s.clone === 'function' ? s.clone() : structuredClone(s))) {
            this.maxSteps = Math.max(1, maxSteps);
            this.cloneState = cloneStateFn;
            this.undoStack = [];
            this.redoStack = [];
            this.nextSnapshotId = 1;
            this.snapshotId = 0;
            this.savedId = 0;
            this.stepLabel = 'Open';
        }

        reset(initialLabel = 'Open') {
            this.undoStack = [];
            this.redoStack = [];
            this.snapshotId = this.savedId = this.nextSnapshotId++;
            this.stepLabel = initialLabel;
        }

        isDirty() {
            return this.snapshotId !== this.savedId;
        }

        markSaved() {
            this.savedId = this.snapshotId;
        }

        canUndo() {
            return this.undoStack.length > 0;
        }

        canRedo() {
            return this.redoStack.length > 0;
        }

        /**
         * Record current state BEFORE mutating the document, drop redo branch,
         * and advance current step label.
         */
        push(currentState, label = 'Edit') {
            this.undoStack.push({
                id: this.snapshotId,
                label: this.stepLabel,
                state: this.cloneState(currentState),
            });
            if (this.undoStack.length > this.maxSteps) {
                this.undoStack.shift();
            }
            this.redoStack = [];
            this.snapshotId = this.nextSnapshotId++;
            this.stepLabel = label;
        }

        /**
         * Discard the most recent `push()` when a gesture was cancelled / too small.
         */
        dropLast() {
            const last = this.undoStack.pop();
            if (last) {
                this.snapshotId = last.id;
                this.stepLabel = last.label;
            }
            return last ? last.state : null;
        }

        undo(currentState) {
            if (!this.undoStack.length) return null;
            this.redoStack.push({
                id: this.snapshotId,
                label: this.stepLabel,
                state: this.cloneState(currentState),
            });
            const prev = this.undoStack.pop();
            this.snapshotId = prev.id;
            this.stepLabel = prev.label;
            return this.cloneState(prev.state);
        }

        redo(currentState) {
            if (!this.redoStack.length) return null;
            this.undoStack.push({
                id: this.snapshotId,
                label: this.stepLabel,
                state: this.cloneState(currentState),
            });
            const next = this.redoStack.pop();
            this.snapshotId = next.id;
            this.stepLabel = next.label;
            return this.cloneState(next.state);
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
        EditorHistory,
    };
});
