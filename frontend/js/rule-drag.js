(() => {
    "use strict";

    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    function mount(grid, { select, move, resize }) {
        const { step, gap, measure, position } = window.omexiRuleCanvas;
        const workspace = grid.closest(".rules-workspace");
        let drag;

        function update() {
            const { box, from, handle, span, pitch, col, row, resizing } = drag;
            if (grid.children[from] !== box || !handle.getClientRects().length) return cancel();

            // Measure relative to the canvas each time. Scrolling moves its origin
            // under a stationary pointer, including while the pointer is captured.
            const rect = grid.getBoundingClientRect();
            const dx = Math.round((drag.clientX - rect.left - drag.startX) / pitch);
            if (resizing) {
                const width = clamp(span + dx, 3, 12 - col);
                if (drag.width === width && box.hasAttribute("data-resizing")) return;
                drag.width = width;
                box.style.setProperty("--rule-span", width);
                box.dataset.resizing = Math.round(width * 100 / 12) + "%";
            } else {
                const dy = Math.round((drag.clientY - rect.top - drag.startY) / step);
                const x = clamp(col + dx, 0, 12 - span);
                const y = clamp(row + dy, 0, 65535);
                if (x === drag.x && y === drag.y) return;
                drag.x = x;
                drag.y = y;
                position(box, x, y);
            }
        }

        function edgeSpeed(pointer, start, length) {
            const edge = Math.min(40, length / 4);
            return Math.round(clamp(Math.min(0, pointer - start - edge) +
                Math.max(0, pointer - start - length + edge), -42, 42) / 3);
        }

        function scrollAtEdge() {
            drag.frame = 0;
            const rect = workspace.getBoundingClientRect();
            // Don't pan vertically during a sideways move that starts near the bottom.
            const dx = Math.abs(drag.clientX - drag.originX) < 4 ? 0 : edgeSpeed(drag.clientX, rect.left, rect.width);
            const dy = drag.resizing || Math.abs(drag.clientY - drag.originY) < 4 ?
                0 : edgeSpeed(drag.clientY, rect.top, rect.height);
            if (!dx && !dy) return;
            const { scrollLeft, scrollTop } = workspace;
            workspace.scrollBy(dx, dy);
            if (scrollLeft === workspace.scrollLeft && scrollTop === workspace.scrollTop) return;
            update();
            if (drag) drag.frame = requestAnimationFrame(scrollAtEdge);
        }

        function preview(event) {
            if (event.pointerId !== drag.id) return;
            if (!drag.moved) {
                if (Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) < 4) return;
                drag.moved = true;
                grid.dataset.moving = "";
                if (!drag.resizing) drag.box.dataset.dragging = "";
            }
            drag.clientX = event.clientX;
            drag.clientY = event.clientY;
            update();
            if (drag && workspace && !drag.frame) drag.frame = requestAnimationFrame(scrollAtEdge);
        }

        function release() {
            const { box, id, frame, listeners, original } = drag;
            listeners.abort();
            if (frame) cancelAnimationFrame(frame);
            if (grid.hasPointerCapture(id)) grid.releasePointerCapture(id);
            for (const [name, value] of original) box.style.setProperty(name, value);
            delete box.dataset.resizing;
            delete box.dataset.dragging;
            delete grid.dataset.moving;
            drag = null;
        }

        function cancel() {
            if (!drag) return;
            const { left, top } = drag;
            release();
            workspace?.scrollTo(left, top);
        }

        function commit(event) {
            if (event.pointerId !== drag.id) return;
            preview(event);
            if (!drag) return;
            const { from, resizing, width, span, x, y, col, row } = drag;
            // Returning the card to its old position for the undo snapshot can
            // temporarily shrink the canvas and clamp its scroll offsets.
            const left = workspace?.scrollLeft;
            const top = workspace?.scrollTop;
            release();
            if (resizing && width !== span) resize(from, width);
            else if (x !== col || y !== row) move(from, x, y);
            else select(from);
            workspace?.scrollTo(left, top);
        }

        function start(event) {
            if (drag || event.button !== 0 || !event.isPrimary) return;
            const handle = event.target.closest(".rule-box-head, [data-rule-grip], [data-rule-resize]");
            const box = handle?.closest("[data-rule-box]");
            if (box?.parentElement !== grid || handle.disabled || !handle.getClientRects().length) return;
            event.preventDefault(); // Keep the insertion point until a drop is committed.
            const rect = grid.getBoundingClientRect();
            const from = Array.prototype.indexOf.call(grid.children, box);
            const span = Number(getComputedStyle(box).getPropertyValue("--rule-span"));
            const pitch = (rect.width + gap) / 12;
            const cards = measure(grid);
            const { x: col, y: row } = cards[from];
            if (!grid.hasAttribute("data-positioned")) {
                // Freeze every flow-layout card before the preview removes one
                // from its slot, or its neighbours would jump into the gap.
                cards.forEach(({ x, top }, i) => position(grid.children[i], x, top / step));
            }
            const original = ["--rule-span", "--rule-start", "--rule-top"].map(name =>
                [name, box.style.getPropertyValue(name)]);

            grid.setPointerCapture(event.pointerId);
            const listeners = new AbortController();
            const { signal } = listeners;
            drag = {
                listeners, box, handle, from, id: event.pointerId,
                originX: event.clientX, originY: event.clientY,
                clientX: event.clientX, clientY: event.clientY, resizing: handle.hasAttribute("data-rule-resize"),
                startX: event.clientX - rect.left, startY: event.clientY - rect.top,
                left: workspace?.scrollLeft, top: workspace?.scrollTop,
                span, pitch, col, row, original, width: span, x: col, y: row
            };
            const lost = event => { if (event.pointerId === drag.id) cancel(); };
            grid.addEventListener("pointermove", preview, { signal });
            grid.addEventListener("pointerup", commit, { signal });
            grid.addEventListener("pointercancel", lost, { signal });
            grid.addEventListener("lostpointercapture", lost, { signal });
            workspace?.addEventListener("scroll", () => { if (drag.moved) update(); }, { signal });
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
