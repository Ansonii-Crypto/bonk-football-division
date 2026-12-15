(() => {
    "use strict";

    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    function mount(grid, { select, move, resize }) {
        const { measure, position } = window.omexiRuleCanvas;
        const { columns, minWidth, maxRows } = window.omexiRuleLayout;
        const workspace = grid.closest(".rules-workspace, .rule-preview");
        let drag;

        function update() {
            const { box, from, span, rows, pitch, col, row, resizing } = drag;
            if (grid.children[from] !== box || !box.getClientRects().length) return cancel();

            // Measure relative to the canvas each time. Scrolling moves its origin
            // under a stationary pointer. Always snap the full displacement
            // from the original press, even when a single event crosses cells.
            const rect = grid.getBoundingClientRect();
            const dx = Math.round((drag.clientX - rect.left - drag.startX) / pitch);
            const dy = Math.round((drag.clientY - rect.top - drag.startY) / pitch);
            if (resizing) {
                const width = resizing === "height" ? span : clamp(span + dx, minWidth, columns - col);
                const height = resizing === "width" ? rows : clamp(rows + dy, 1, maxRows);
                if (drag.width === width && drag.height === height && box.hasAttribute("data-resizing")) return;
                drag.width = width;
                drag.height = height;
                box.style.setProperty("--rule-span", width);
                box.style.setProperty("--rule-height", height);
                box.dataset.resizing = width + " × " + height;
            } else {
                const x = clamp(col + dx, 0, columns - span);
                const y = clamp(row + dy, 0, maxRows);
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
            // Only scroll along axes that are being manipulated.
            const dx = drag.resizing === "height" || Math.abs(drag.clientX - drag.originX) < 4 ?
                0 : edgeSpeed(drag.clientX, rect.left, rect.width);
            const dy = drag.resizing === "width" || Math.abs(drag.clientY - drag.originY) < 4 ?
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
            const { from, resizing, width, span, height, rows, x, y, col, row } = drag;
            // Returning the card to its old position for the undo snapshot can
            // temporarily shrink the canvas and clamp its scroll offsets.
            const left = workspace?.scrollLeft;
            const top = workspace?.scrollTop;
            release();
            if (resizing && (width !== span || height !== rows)) {
                resize(from, width, height === rows ? undefined : height);
            } else if (x !== col || y !== row) move(from, x, y);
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
            const pitch = rect.width / columns;
            const { x: col, y: row, height: rows } = measure(grid)[from];
            const original = ["--rule-span", "--rule-height", "--rule-start", "--rule-row"].map(name =>
                [name, box.style.getPropertyValue(name)]);

            grid.setPointerCapture(event.pointerId);
            const listeners = new AbortController();
            const { signal } = listeners;
            drag = {
                listeners, box, from, id: event.pointerId,
                originX: event.clientX, originY: event.clientY,
                clientX: event.clientX, clientY: event.clientY, resizing: handle.dataset.ruleResize,
                startX: event.clientX - rect.left, startY: event.clientY - rect.top,
                left: workspace?.scrollLeft, top: workspace?.scrollTop,
                span, rows, pitch, col, row, original, width: span, height: rows, x: col, y: row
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
