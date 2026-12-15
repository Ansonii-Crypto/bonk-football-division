(() => {
    "use strict";

    const step = 16;
    const gap = 12;
    const observers = new WeakMap();
    const byPosition = (a, b) => a.y - b.y || a.x - b.x;
    const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width;

    // Read the visible positions when leaving automatic layout. Offsets from
    // the grid stay stable even if the workspace has been scrolled.
    function measure(grid) {
        const rect = grid.getBoundingClientRect();
        const pitch = (rect.width + gap) / 12;
        return Array.from(grid.children, card => {
            const bounds = card.getBoundingClientRect();
            return {
                x: Math.round((bounds.left - rect.left) / pitch),
                top: bounds.top - rect.top,
                y: Math.round((bounds.top - rect.top) / step),
                height: Math.ceil((bounds.height + gap) / step)
            };
        });
    }

    function position(card, x, y) {
        card.style.setProperty("--rule-start", x + 1);
        card.style.setProperty("--rule-top", y * step + "px");
    }

    // Rows are independent across columns. A longer paragraph can expand
    // downwards without covering the next box or moving an unrelated column.
    function resolve(grid, boxes, priority = -1) {
        if (!grid.clientWidth || grid.hasAttribute("data-moving")) return;
        const items = boxes.map((box, index) => ({
            index, width: box.width, x: box.x ?? 0, y: box.y ?? 0,
            height: Math.ceil((grid.children[index].getBoundingClientRect().height + gap) / step)
        }));
        const moved = items[priority];
        const floor = Array(12).fill(0);
        for (const item of items.sort(byPosition)) {
            const end = item.x + item.width;
            for (let i = item.x; i < end; i++) item.y = Math.max(item.y, floor[i]);
            if (moved && item !== moved && overlaps(item, moved) &&
                item.y + item.height > moved.y && item.y < moved.y + moved.height) {
                item.y = moved.y + moved.height;
            }
            if (item === moved) item.y = boxes[priority].y;
            for (let i = item.x; i < end; i++) floor[i] = Math.max(floor[i], item.y + item.height);
            position(grid.children[item.index], item.x, item.y);
            // Save positions only for a deliberate edit. Wrapping on a smaller
            // screen never changes the owner's preferred coordinates.
            if (moved) boxes[item.index].y = item.y;
        }
    }

    function release(grid) {
        observers.get(grid)?.disconnect();
        observers.delete(grid);
    }

    function mount(grid, boxes, priority = -1) {
        release(grid);
        const manual = boxes.some(box => box.x !== undefined);
        grid.toggleAttribute("data-positioned", manual);
        if (!manual) return;
        boxes.forEach((box, i) => position(grid.children[i], box.x ?? 0, box.y ?? 0));
        resolve(grid, boxes, priority);
        const observer = new ResizeObserver(() => resolve(grid, boxes));
        for (const card of grid.children) observer.observe(card);
        observers.set(grid, observer);
    }

    window.omexiRuleCanvas = Object.freeze({ step, gap, position, mount, release, measure, byPosition });
})();
