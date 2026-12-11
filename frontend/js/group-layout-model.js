(function (root) {
    "use strict";
    const keys = ["banner", "icon", "name", "members", "invite"];
    const columns = 192;
    const rows = 40;
    const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
    const snap = (value, step) => Math.round(value / step) * step;
    const studSize = (size) => ({ x: size.width / columns, y: size.height / rows });

    function boundRect(rect, size) {
        const step = studSize(size);
        const w = clamp(rect.w, step.x, size.width * 2);
        const h = clamp(rect.h, step.y, size.height * 2);
        // Retain a sliver so a layer can always be recovered from the artboard.
        const visibleX = Math.min(1, step.x);
        const visibleY = Math.min(1, step.y);
        return {
            x: clamp(rect.x, visibleX - w, size.width - visibleX),
            y: clamp(rect.y, visibleY - h, size.height - visibleY),
            w,
            h
        };
    }

    function readRect(rect, fallback, size, units) {
        const read = (key, extent) => {
            const value = rect?.[key];
            if (!Number.isFinite(value)) return fallback[key];
            return units !== "base" && value >= 0 && value <= 1 ? value * extent : value;
        };
        const position = {
            x: read("x", size.width), y: read("y", size.height),
            w: read("w", size.width), h: read("h", size.height)
        };
        // Older layouts had a separate description area below the artwork.
        // Move layers entirely in that area back into the artwork when displaying them.
        if (units !== "base" && position.y >= size.height) {
            position.y = Math.max(0, size.height - position.h);
        }
        return boundRect(position, size);
    }

    function moveRect(rect, pointer, grip, size) {
        const step = studSize(size);
        const position = (cursor, offset, extent, increment) => {
            if (cursor <= 0) return -offset;
            if (cursor >= extent) return extent - offset;
            return clamp(snap(cursor - offset, increment), -offset, extent - offset);
        };
        return boundRect({
            ...rect,
            x: position(pointer.x, grip.x, size.width, step.x),
            y: position(pointer.y, grip.y, size.height, step.y)
        }, size);
    }

    function resizeRect(rect, delta, handle, size, minimum) {
        const step = studSize(size);
        const next = { ...rect };
        function resizeAxis(position, length, movement, stepSize, minSize, maxSize, fromStart) {
            const min = Math.ceil(minSize / stepSize) * stepSize;
            const nextLength = clamp(snap(length + (fromStart ? -movement : movement), stepSize), min, maxSize);
            return { position: fromStart ? position + length - nextLength : position, length: nextLength };
        }
        if (handle.includes("w") || handle.includes("e")) {
            const axis = resizeAxis(rect.x, rect.w, delta.x, step.x, minimum.w, size.width * 2, handle.includes("w"));
            next.x = axis.position;
            next.w = axis.length;
        }
        if (handle.includes("n") || handle.includes("s")) {
            const axis = resizeAxis(rect.y, rect.h, delta.y, step.y, minimum.h, size.height * 2, handle.includes("n"));
            next.y = axis.position;
            next.h = axis.length;
        }
        return boundRect(next, size);
    }

    const cleanKeys = (value) => Array.isArray(value) ? [...new Set(value.filter((key) => keys.includes(key)))] : [];
    const normalize = (layout) => {
        const layerOrder = cleanKeys(layout?.layerOrder);
        return {
            layerOrder: [...layerOrder, ...keys.filter((key) => !layerOrder.includes(key))],
            hiddenLayers: cleanKeys(layout?.hiddenLayers),
            lockedLayers: cleanKeys(layout?.lockedLayers)
        };
    };
    const move = (layout, key, direction) => {
        const order = normalize(layout).layerOrder;
        const index = order.indexOf(key);
        if (index < 0) return order;
        const target = Math.max(0, Math.min(order.length - 1, index + Math.sign(direction)));
        [order[index], order[target]] = [order[target], order[index]];
        return order;
    };
    const api = Object.freeze({ keys: Object.freeze(keys), columns, rows, studSize, boundRect, readRect, moveRect, resizeRect, normalize, move });
    root.omexiGroupLayout = api;
    if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
