(() => {
    "use strict";

    const colors = /^#[\da-f]{6}$/i;
    const patterns = new Set(["solid", "gradient", "grid", "dots", "stripes"]);
    const areaIcons = {
        nameplate: "M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM11 12a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM14 10h4m-4 4h3",
        full_profile: "M20 20c0-4-3.5-6.5-8-6.5S4 16 4 20M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z",
        compact_profile: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM7 18c0-5 10-5 10 0",
        member_row: "M4 6h2m4 0h10M4 12h2m4 0h10M4 18h2m4 0h10",
        notes_profile: "M5 5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-5-7 5ZM9 8h6m-6 4h4",
        dm_profile: "M7 17H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7l-5 4ZM7 9h10m-10 4h6"
    };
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

    // Keep the existing select as the editor's value source. Native radio groups
    // make the available choices visible and support arrow-key navigation.
    function showChoices(select) {
        const title = select.labels[0];
        const group = document.createElement("div");
        group.className = "profile-surface-choices";
        group.setAttribute("role", "radiogroup");
        group.setAttribute("aria-label", title.textContent);
        const items = Array.from(select.options, (option) => {
            const label = document.createElement("label");
            label.className = "profile-surface-choice";
            const input = document.createElement("input");
            input.type = "radio";
            input.name = select.id;
            input.value = option.value;
            input.addEventListener("change", () => {
                if (!input.checked) return;
                select.value = option.value;
                select.dispatchEvent(new Event("change", { bubbles: true }));
            });
            const tile = document.createElement("span");
            tile.className = "profile-surface-tile";
            tile.setAttribute("aria-hidden", "true");
            const sample = document.createElement("span");
            if (areaIcons[option.value]) {
                const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
                const path = document.createElementNS(icon.namespaceURI, "path");
                icon.setAttribute("viewBox", "0 0 24 24");
                path.setAttribute("d", areaIcons[option.value]);
                icon.append(path);
                sample.append(icon);
            }
            tile.append(sample);
            label.append(input, tile, option.textContent);
            group.append(label);
            return { input, sample };
        });
        select.hidden = true;
        title.hidden = true;
        const caption = document.createElement("p");
        caption.className = "user-settings-label";
        caption.textContent = select.hasAttribute("data-profile-surface-select") ? "Profile area" : "Background style";
        group.setAttribute("aria-label", caption.textContent);
        select.after(caption, group);
        return (getBackground) => {
            for (const { input, sample } of items) {
                input.checked = select.value === input.value;
                input.disabled = select.disabled;
                const background = getBackground(input.value);
                paintBackground(sample, background);
                if (background?.pattern === "grid" || background?.pattern === "dots") {
                    sample.style.backgroundSize = "10px 10px";
                }
            }
        };
    }

    function mount(section) {
        const field = section.querySelector("[data-profile-surface-select]");
        const controls = section.querySelector("[data-profile-surface-controls]");
        const preview = section.querySelector("[data-profile-surface-preview]");
        const previewBody = preview.querySelector(".profile-surface-preview-body");
        const previewName = preview.querySelector("[data-profile-surface-preview-name]");
        const previewStatus = preview.querySelector("[data-profile-surface-preview-status]");
        const help = section.querySelector("[data-profile-surface-help]");
        const editor = window.omexiGroupChatBackground.mount(controls, { idPrefix: "profile-surface", preview: previewBody });
        const pattern = controls.querySelector("[data-group-chat-pattern]");
        const updateAreas = showChoices(field);
        const updatePatterns = showChoices(pattern);
        const base = controls.querySelector("#profile-surface-base");
        const accent = controls.querySelector("#profile-surface-accent");
        for (const [key, label] of [["base", "Base colour"], ["accent", "Accent colour"]]) {
            controls.querySelector(`label[for="profile-surface-${key}-hex"]`).textContent = label;
        }
        let active = field.value;
        let locked = false;
        let drafts = {};

        function rememberDraft() {
            const change = editor.getChanges();
            if (change.valid) {
                const original = ownSurfaces[active] || null;
                const unchanged = ["pattern", "base", "accent", "angle"].every(key => original?.[key] === change.background?.[key]);
                if (unchanged) delete drafts[active];
                else drafts[active] = change.background;
            }
            return change.valid;
        }

        const draftOf = (key) => Object.hasOwn(drafts, key) ? drafts[key] : ownSurfaces[key];

        function loadSurface() {
            active = field.value;
            help.textContent = field.selectedOptions[0].dataset.help;
            preview.dataset.profilePreviewKind = active;
            editor.load(draftOf(active));
        }

        function sync() {
            const { valid, background } = editor.getChanges();
            field.disabled = locked || !valid;
            updateAreas((key) => key === active && valid ? background : draftOf(key));
            updatePatterns((key) => key === "default" ? null : {
                pattern: key, base: base.value, accent: accent.value,
                angle: key === background?.pattern ? background.angle : undefined
            });
            if (valid) {
                const memberName = active === "member_row";
                paintBackground(previewBody, memberName ? null : background);
                paintBackground(previewName, memberName ? background : null);
            }
        }
        editor.connect(sync);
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
                sync();
            },
            getUpdates() {
                return rememberDraft() ? { ...drafts } : null;
            }
        };
    }

    window.omexiProfileSurfaces = Object.freeze({ mount, paint, setOwn });
})();
