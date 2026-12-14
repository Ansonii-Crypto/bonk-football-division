(() => {
    "use strict";

    const observers = new WeakMap();
    const slideDistance = 8;

    function detach(card) {
        observers.get(card)?.disconnect();
        observers.delete(card);
    }

    function attach(card, row, history) {
        detach(card);
        const host = card.offsetParent;
        if (!row || !history || !host) return;

        const rowBounds = row.getBoundingClientRect();
        // Capture the row's position once so scrolling the roster does not move its card.
        const anchor = rowBounds.top + rowBounds.height / 2 - history.getBoundingClientRect().top;

        function position() {
            const frame = history.getBoundingClientRect();
            const hostBounds = host.getBoundingClientRect();
            const left = frame.left + history.clientLeft;
            const top = frame.top + history.clientTop;
            const right = Math.min(hostBounds.left, left + history.clientWidth) - slideDistance;
            const width = right - left;
            const height = history.clientHeight;
            card.style.visibility = width > 0 && height > 0 ? "visible" : "hidden";
            if (width <= 0 || height <= 0) return;

            card.style.width = `${width}px`;
            card.style.maxHeight = `${height}px`;
            const size = card.getBoundingClientRect();
            const idealTop = frame.top + anchor - size.height / 2;
            const cardTop = Math.max(top, Math.min(idealTop, top + height - size.height));
            card.style.left = `${right - size.width - hostBounds.left - host.clientLeft}px`;
            card.style.top = `${cardTop - hostBounds.top - host.clientTop}px`;
        }

        position();
        const observer = new ResizeObserver(position);
        observer.observe(history);
        observer.observe(card);
        observers.set(card, observer);
    }

    window.omexiMemberProfilePosition = Object.freeze({ attach, detach });
})();
