(() => {
    "use strict";

    const observers = new WeakMap();
    const byPosition = (a, b) => a.y - b.y || a.x - b.x;
    const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width;
    // The previous editor reserved seven rows for a short box on its
    // full-size canvas. Keep that footprint for already placed messages.
    const minimumAutoRows = 7;
    const referenceCellSize = 16;
    const pitch = grid => grid.getBoundingClientRect().width / window.omexiRuleLayout.columns;

    // Cell coordinates are the source of truth. Reading them back from pixels
    // would accumulate rounding errors when a canvas is thousands of rows tall.
    function measure(grid) {
        const size = pitch(grid);
        return Array.from(grid.children, card => {
            const x = Number(card.style.getPropertyValue("--rule-start")) - 1;
            const y = Number(card.style.getPropertyValue("--rule-row")) - 1;
            const height = Number(card.style.getPropertyValue("--rule-height"));
            return { x, y, top: y * size, height };
        });
    }

    function position(card, x, y) {
        card.style.setProperty("--rule-start", x + 1);
        card.style.setProperty("--rule-row", y + 1);
    }

    function resolve(grid, boxes, priority = -1) {
        const size = pitch(grid);
        if (!size || grid.hasAttribute("data-moving")) return;
        const { columns } = window.omexiRuleLayout;
        const items = [];
        let left = 0, top = 0, bottom = 0;
        for (const [index, box] of boxes.entries()) {
            const card = grid.children[index];
            if (card.hidden) continue;
            const body = card.querySelector(".rule-content");
            const contentRows = Math.ceil((body.getBoundingClientRect().height + 4) / Math.min(size, referenceCellSize));
            const height = box.height ?? Math.max(minimumAutoRows, contentRows);
            if (left + box.width > columns) {
                left = 0;
                top = bottom;
            }
            const item = { index, width: box.width, x: box.x ?? left, y: box.y ?? top, height };
            items.push(item);
            left = item.x + item.width;
            bottom = Math.max(bottom, item.y + height);
        }

        // A deliberate drop gets priority. Other boxes keep their coordinates
        // unless the new footprint intersects them. Rewrapping is display only.
        const moved = items.find(item => item.index === priority);
        const floor = Array(columns).fill(0);
        for (const item of items.sort(byPosition)) {
            const end = item.x + item.width;
            if (item !== moved) {
                for (let i = item.x; i < end; i++) item.y = Math.max(item.y, floor[i]);
                if (moved && overlaps(item, moved) && item.y + item.height > moved.y && item.y < moved.y + moved.height) {
                    item.y = moved.y + moved.height;
                }
            }
            for (let i = item.x; i < end; i++) floor[i] = Math.max(floor[i], item.y + item.height);
            const card = grid.children[item.index];
            position(card, item.x, item.y);
            card.style.setProperty("--rule-height", item.height);
            const handle = card.querySelector('[data-rule-resize="height"]');
            if (handle) handle.setAttribute("aria-valuenow", item.height);
            if (moved) boxes[item.index].y = item.y;
        }
    }

    // Search beside the source in both directions before looking down.
    // Existing boxes never change width or jump to another row on duplication.
    function vacancy(boxes, positions, source, width, height) {
        const { columns } = window.omexiRuleLayout;
        const start = positions[source];
        const right = start.x + boxes[source].width;
        const occupied = positions.map((p, i) => ({ ...p, width: boxes[i].width }));
        const rows = [...new Set([start.y, ...occupied.map(p => p.y + p.height).filter(y => y > start.y)])];
        for (const y of rows.sort((a, b) => a - b)) {
            const obstacles = occupied.filter(p => p.y < y + height && p.y + p.height > y);
            const candidates = [right, start.x - width, 0, ...obstacles.map(p => p.x + p.width)];
            if (y !== start.y) candidates.unshift(Math.min(start.x, columns - width));
            for (const x of candidates) {
                if (x >= 0 && x + width <= columns && !obstacles.some(p => overlaps({ x, width }, p))) return { x, y };
            }
        }
    }

    function setBackground(target, background) {
        window.omexiGroupChatBackground.apply(target, background);
        target.toggleAttribute("data-custom-background", Boolean(background));
        const alignedGrid = background?.pattern === "grid" && Boolean(target.style.backgroundImage);
        target.toggleAttribute("data-rule-grid-background", alignedGrid);
        target.style.setProperty("--rule-grid-image", alignedGrid ? target.style.backgroundImage : "");
        if (alignedGrid) target.style.backgroundImage = "";
    }

    function release(grid) {
        observers.get(grid)?.();
        observers.delete(grid);
    }

    function mount(grid, boxes, priority = -1) {
        release(grid);
        grid.style.setProperty("--rule-columns", window.omexiRuleLayout.columns);
        grid.style.setProperty("--rule-reference-pitch", referenceCellSize + "px");
        boxes.forEach((box, i) => {
            const card = grid.children[i];
            card.toggleAttribute("data-fixed-height", box.height !== undefined);
            card.style.setProperty("--rule-span", box.width);
            card.style.setProperty("--rule-height", box.height ?? 1);
            position(card, box.x ?? 0, box.y ?? 0);
        });
        resolve(grid, boxes, priority);
        // A content resize can change the height of the observed grid itself.
        // Write the new tracks in the next frame, outside the observer delivery.
        let frame;
        const observer = new ResizeObserver(() => {
            if (!frame) frame = requestAnimationFrame(() => {
                frame = 0;
                resolve(grid, boxes);
            });
        });
        observer.observe(grid);
        for (const body of grid.querySelectorAll(".rule-content")) observer.observe(body);
        observers.set(grid, () => {
            observer.disconnect();
            if (frame) cancelAnimationFrame(frame);
        });
    }

    window.omexiRuleCanvas = Object.freeze({ position, mount, release, measure, byPosition, vacancy, setBackground });
})();
