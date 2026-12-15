(() => {
    "use strict";

    const margin = 8;
    const gap = 6;
    let active;

    // Keep the menu attached to the control, even if a list scrolls underneath it.
    function positionMenu() {
        if (!active) return;
        const { panel, anchor, placement } = active;
        const box = anchor.getBoundingClientRect();
        if (!box.width || !box.height) return active.close();
        const { width, height } = panel.getBoundingClientRect();
        const maxLeft = window.innerWidth - width - margin;
        const maxTop = window.innerHeight - height - margin;
        const right = box.right + gap;
        const left = box.left - width - gap;
        let x = right;
        let y = box.top + (box.height - height) / 2;
        if (placement === "dropdown") {
            x = box.right - width;
            y = box.bottom + gap;
            if (y > maxTop && box.top - gap - height >= margin) y = box.top - gap - height;
        } else if (placement === "overlay") {
            // A tall message may extend beyond both edges of its scrollable history.
            const thread = anchor.closest(".dm-thread").getBoundingClientRect();
            const top = Math.max(0, box.top, thread.top);
            const bottom = Math.min(window.innerHeight, box.bottom, thread.bottom);
            x = box.left + (box.width - width) / 2;
            y = (top + bottom - height) / 2;
        } else if (right > maxLeft) {
            if (left >= margin) {
                x = left;
            } else {
                // Full-width rows on compact screens have no room on either side.
                x = box.left + (box.width - width) / 2;
                y = box.bottom + gap;
                if (y > maxTop && box.top > window.innerHeight - box.bottom) y = box.top - gap - height;
            }
        }
        panel.style.setProperty("--dm-message-action-panel-left", Math.round(Math.max(margin, Math.min(x, maxLeft))) + "px");
        panel.style.setProperty("--dm-message-action-panel-top", Math.round(Math.max(margin, Math.min(y, maxTop))) + "px");
    }

    const resize = new ResizeObserver(positionMenu);
    const visibility = new IntersectionObserver((entries) => {
        for (const entry of entries) {
            if (entry.target === active?.anchor && !entry.isIntersecting) active.close();
        }
    });
    document.addEventListener("scroll", (event) => {
        if (active && event.target.contains(active.anchor)) positionMenu();
    }, { capture: true, passive: true });
    window.addEventListener("resize", positionMenu);
    window.addEventListener("omexi:view-changing", () => active?.close());
    document.addEventListener("pointerdown", (event) => {
        if (active && !active.panel.contains(event.target) && !active.trigger.contains(event.target)) active.close();
    }, true);

    function create(id, sections) {
        const panel = document.createElement("div");
        panel.className = "dm-message-action-panel";
        panel.id = id;
        panel.setAttribute("role", "menu");
        panel.setAttribute("aria-hidden", "true");
        const sectionsUi = sections.map((items, index) => {
            const separator = document.createElement("div");
            separator.className = "dm-message-action-separator";
            separator.setAttribute("role", "separator");
            if (index) panel.append(separator);
            const group = document.createElement("div");
            group.className = "dm-message-action-group";
            group.setAttribute("role", "group");
            panel.append(group);
            for (const [action, label] of Object.entries(items)) {
                const button = document.createElement("button");
                button.type = "button";
                button.setAttribute("role", "menuitem");
                button.className = "dm-message-action";
                button.tabIndex = -1;
                button.dataset.action = action;
                button.textContent = label;
                group.append(button);
            }
            return { group, separator };
        });
        document.body.append(panel);

        function close(restoreFocus = false) {
            if (active?.panel !== panel) return;
            const { trigger, onClose } = active;
            active = null;
            visibility.disconnect();
            resize.disconnect();
            panel.classList.remove("is-open");
            onClose?.();
            if (restoreFocus && trigger.isConnected) trigger.focus({ preventScroll: true });
            panel.setAttribute("aria-hidden", "true");
        }

        function open({ label, anchor, trigger = anchor, placement = "beside", actions, onClose, focus = true }) {
            active?.close();
            const buttons = [];
            for (const { group, separator } of sectionsUi) {
                const previous = buttons.length;
                for (const button of group.children) {
                    button.hidden = typeof actions[button.dataset.action] !== "function";
                    if (!button.hidden) buttons.push(button);
                }
                group.hidden = previous === buttons.length;
                separator.hidden = group.hidden || !previous;
            }
            if (!buttons.length) return;
            active = { panel, anchor, trigger, placement, actions, buttons, close, onClose };
            panel.setAttribute("aria-label", label);
            panel.setAttribute("aria-hidden", "false");
            panel.classList.add("is-open");
            panel.scrollTop = 0;
            resize.observe(anchor);
            resize.observe(panel);
            visibility.observe(anchor);
            positionMenu();
            if (focus) buttons[0].focus({ preventScroll: true });
        }

        panel.addEventListener("click", (event) => {
            event.stopPropagation();
            const button = event.target.closest("[data-action]");
            if (active?.panel !== panel || !active.buttons.includes(button)) return;
            const action = active.actions[button.dataset.action];
            close(true);
            action();
        });
        panel.addEventListener("keydown", (event) => {
            if (active?.panel !== panel) return;
            const { buttons } = active;
            if (event.key === "Escape" || event.key === "Tab") {
                if (event.key === "Escape") event.preventDefault();
                event.stopPropagation();
                close(true);
                return;
            }
            const index = buttons.indexOf(document.activeElement);
            const next = { Home: 0, End: -1, ArrowDown: (index + 1) % buttons.length, ArrowUp: index - 1 }[event.key];
            if (typeof next !== "number") return;
            event.preventDefault();
            const target = buttons.at(next);
            target.focus({ preventScroll: true });
            target.scrollIntoView({ block: "nearest" });
        });
        return { panel, open, close };
    }

    function bind(element, handler) {
        element.addEventListener("contextmenu", handler);
        element.addEventListener("keydown", (event) => {
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) handler(event);
        });
    }

    async function copy(value) {
        if (value == null) return;
        const copied = await window.omexiCopyToClipboard(String(value));
        window.dispatchEvent(new CustomEvent("omexi:toast", { detail: {
            message: copied ? "Copied to clipboard." : "Could not copy to the clipboard.",
            variant: copied ? "success" : "error"
        } }));
    }

    window.omexiContextMenu = Object.freeze({ create, bind, copy });
})();
