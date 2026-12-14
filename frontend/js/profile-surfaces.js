(() => {
    "use strict";

    const colors = /^#[\da-f]{6}$/i;
    const patterns = new Set(["solid", "gradient", "grid", "dots", "stripes"]);
    let ownId = "";
    let ownSurfaces = {};

    const channelsOf = (color) => color.slice(1).match(/.{2}/g).map((hex) => parseInt(hex, 16) / 255);

    const luminance = (color) => {
        const channels = color.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
        return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    };

    function paintBackground(element, background) {
        if (!element) return;
        const valid = background && patterns.has(background.pattern) && colors.test(background.base) && colors.test(background.accent);
        window.omexiGroupChatBackground.apply(element, valid ? background : null);
        element.toggleAttribute("data-profile-surface-painted", Boolean(valid));
        if (valid) {
            const baseColors = channelsOf(background.base);
            const accentColors = channelsOf(background.accent);
            const alpha = background.pattern === "gradient" ? 1 : background.pattern === "solid" ? 0 : 1 / 3;
            const base = luminance(baseColors);
            const accent = luminance(baseColors.map((value, index) => value * (1 - alpha) + accentColors[index] * alpha));
            const light = (base + accent) / 2 > 0.179;
            if ((base > 0.179) !== (accent > 0.179)) {
                // A uniform overlay keeps text readable across gradients with both light and dark stops.
                const overlay = light ? "#ffffff99" : "#000000a6";
                element.style.backgroundImage = `linear-gradient(${overlay}, ${overlay}), ${element.style.backgroundImage}`;
            }
            element.style.setProperty("--profile-surface-ink", light ? "#000000" : "#ffffff");
            element.style.setProperty("--profile-surface-icon-filter", light ? "brightness(0)" : "brightness(0) invert(1)");
        } else {
            element.style.removeProperty("--profile-surface-ink");
            element.style.removeProperty("--profile-surface-icon-filter");
        }
    }

    function paint(element, key, surfaces, { userId, self = false } = {}) {
        if (!element) return;
        if (key && (self || (ownId && String(userId) === ownId))) {
            element.dataset.ownProfileSurface = key;
            paintBackground(element, ownSurfaces[key]);
        } else {
            delete element.dataset.ownProfileSurface;
            paintBackground(element, surfaces?.[key]);
        }
    }

    function setOwn(userId, surfaces) {
        ownId = String(userId || "");
        ownSurfaces = surfaces || {};
        for (const element of document.querySelectorAll("[data-own-profile-surface]")) {
            paintBackground(element, ownSurfaces[element.dataset.ownProfileSurface]);
        }
        document.querySelectorAll("[data-user-nameplate]").forEach((element) => paint(element, "nameplate", null, { self: true }));
    }

    function mount(section) {
        const field = section.querySelector("[data-profile-surface-select]");
        const controls = section.querySelector("[data-profile-surface-controls]");
        const preview = section.querySelector("[data-profile-surface-preview]");
        const previewBody = preview.querySelector(".profile-surface-preview-body");
        const previewName = preview.querySelector("[data-profile-surface-preview-name]");
        const previewStatus = preview.querySelector("[data-profile-surface-preview-status]");
        const editor = window.omexiGroupChatBackground.mount(controls, { idPrefix: "profile-surface", preview: previewBody });
        let active = field.value;
        let locked = false;
        let drafts = {};

        function rememberDraft() {
            const change = editor.getChanges();
            if (change.valid && change.dirty) drafts[active] = change.background;
            return change.valid;
        }

        function loadSurface() {
            active = field.value;
            preview.dataset.profilePreviewKind = active;
            editor.load(Object.hasOwn(drafts, active) ? drafts[active] : ownSurfaces[active]);
        }

        editor.connect(() => {
            const { valid, background } = editor.getChanges();
            field.disabled = locked || !valid;
            if (valid) {
                const memberName = active === "member_row";
                paintBackground(previewBody, memberName ? null : background);
                paintBackground(previewName, memberName ? background : null);
            }
        });
        field.addEventListener("change", () => {
            if (rememberDraft()) loadSurface();
            else field.value = active;
        });
        loadSurface();

        return {
            open(name, status) {
                drafts = {};
                previewName.textContent = name;
                previewStatus.textContent = status || "No status set";
                loadSurface();
            },
            setLocked(value) {
                locked = value;
                editor.setLocked(value);
                field.disabled = locked || !editor.getChanges().valid;
            },
            getUpdates() {
                return rememberDraft() ? { ...drafts } : null;
            }
        };
    }

    window.omexiProfileSurfaces = Object.freeze({ mount, paint, setOwn });
})();
