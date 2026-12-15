(() => {
    "use strict";

    function mount(grid, { select, move, resize }) {
        const workspace = grid.closest(".rules-workspace");
        const indexOf = box => Array.prototype.indexOf.call(grid.children, box);
        let drag;

        function clearDrop() {
            if (!drag.target) return;
            delete drag.target.dataset.drop;
            delete drag.target.dataset.dropAxis;
            drag.target = null;
        }

        function locateDrop() {
            const { x, y, box } = drag;
            // Pointer capture retargets events to the grid, even over a different card.
            const candidate = document.elementFromPoint(x, y)?.closest("[data-rule-box]");
            const target = candidate !== box && candidate?.parentElement === grid ? candidate : null;
            if (target !== drag.target) clearDrop();
            if (!target) return;
            drag.target = target;
            const rect = target.getBoundingClientRect();
            const sameRow = Math.abs(box.getBoundingClientRect().top - rect.top) < 1;
            const after = sameRow ? x >= rect.left + rect.width / 2 : y >= rect.top + rect.height / 2;
            const axis = sameRow ? "x" : "y";
            const position = after ? "after" : "before";
            if (target.dataset.dropAxis !== axis) target.dataset.dropAxis = axis;
            if (target.dataset.drop !== position) target.dataset.drop = position;
        }

        function scrollAtEdge() {
            drag.frame = 0;
            const rect = workspace.getBoundingClientRect();
            const { x, y } = drag;
            if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return;
            const edge = Math.min(42, rect.height / 4);
            const amount = Math.min(0, y - rect.top - edge) + Math.max(0, y - rect.bottom + edge);
            if (!amount) return;
            const previous = workspace.scrollTop;
            workspace.scrollTop += Math.round(amount / 3);
            if (workspace.scrollTop === previous) return;
            locateDrop();
            drag.frame = requestAnimationFrame(scrollAtEdge);
        }

        function preview(event) {
            if (event.pointerId !== drag.id) return;
            const { box, handle, startX, startY, resizing } = drag;
            if (grid.children[drag.from] !== box || !handle.getClientRects().length) return cancel();
            const dx = event.clientX - startX;
            if (!drag.moved) {
                if (Math.hypot(dx, event.clientY - startY) < 4) return;
                drag.moved = true;
                if (!resizing) box.dataset.dragging = "";
            }
            if (resizing) {
                const span = Math.max(3, Math.min(12, Math.round(drag.span + dx / drag.pitch)));
                if (drag.width === span) return;
                drag.width = span;
                box.style.setProperty("--rule-span", span);
                box.dataset.resizing = Math.round(span * 100 / 12) + "%";
            } else {
                drag.x = event.clientX;
                drag.y = event.clientY;
                locateDrop();
                if (workspace && !drag.frame) drag.frame = requestAnimationFrame(scrollAtEdge);
            }
        }

        function cancel() {
            if (!drag) return;
            const { box, id, frame, listeners } = drag;
            listeners.abort();
            if (frame) cancelAnimationFrame(frame);
            if (grid.hasPointerCapture(id)) grid.releasePointerCapture(id);
            clearDrop();
            if (drag.resizing) box.style.setProperty("--rule-span", drag.original);
            delete box.dataset.resizing;
            delete box.dataset.dragging;
            drag = null;
        }

        function commit(event) {
            if (event.pointerId !== drag.id) return;
            preview(event);
            if (!drag) return;
            const { from, resizing, width, moved, span, target } = drag;
            // The destination is an index in the array after removal of the source.
            const slot = target && indexOf(target) + Number(target.dataset.drop === "after");
            cancel();
            if (!moved) select(from);
            else if (resizing && width !== span) resize(from, width);
            else if (target) {
                const to = slot > from ? slot - 1 : slot;
                if (to !== from) move(from, to);
            }
        }

        function start(event) {
            if (drag || event.button !== 0 || !event.isPrimary) return;
            const handle = event.target.closest("[data-rule-grip], [data-rule-resize]");
            const box = handle?.closest("[data-rule-box]");
            if (box?.parentElement !== grid || handle.disabled || !handle.getClientRects().length) return;
            event.preventDefault(); // Keep the insertion point in the active text or code editor.
            const original = box.style.getPropertyValue("--rule-span");
            const span = Number(original);
            const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
            // Measure once. A larger span may wrap the card to a new row mid-drag.
            const pitch = (box.getBoundingClientRect().width + gap) / span;
            grid.setPointerCapture(event.pointerId);
            const listeners = new AbortController();
            const { signal } = listeners;
            drag = {
                listeners, box, handle, from: indexOf(box), id: event.pointerId,
                startX: event.clientX, startY: event.clientY, resizing: handle.hasAttribute("data-rule-resize"),
                span, original, pitch, target: null
            };
            const lost = event => { if (event.pointerId === drag.id) cancel(); };
            grid.addEventListener("pointermove", preview, { signal });
            grid.addEventListener("pointerup", commit, { signal });
            grid.addEventListener("pointercancel", lost, { signal });
            grid.addEventListener("lostpointercapture", lost, { signal });
            window.addEventListener("blur", cancel, { signal });
            window.addEventListener("resize", cancel, { signal });
            window.addEventListener("keydown", event => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                cancel();
            }, { capture: true, signal });
        }

        function destroy() {
            cancel();
            grid.removeEventListener("pointerdown", start);
        }

        grid.addEventListener("pointerdown", start);
        return { cancel, destroy };
    }

    window.omexiRuleDrag = Object.freeze({ mount });
})();
