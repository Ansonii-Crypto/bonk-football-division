(() => {
    "use strict";

    const styles = {
        solid: "Solid",
        gradient: "Gradient",
        grid: "Grid",
        dots: "Dots",
        stripes: "Lines"
    };
    const defaults = { base: "#F6E7D9", accent: "#D78A60" };
    const defaultAngles = { gradient: 145, stripes: 45 };
    const hexColor = (value) => /^#[\da-f]{6}$/i.test(value);
    const hasAngle = (pattern) => Object.hasOwn(defaultAngles, pattern);
    const validAngle = (value) => Number.isInteger(value) && value >= 0 && value < 360;
    const angleOf = (background) => validAngle(background.angle) ? background.angle : defaultAngles[background.pattern];

    // Check both extremes since the same ink needs to work across the whole surface.
    const channelsOf = color => color.slice(1).match(/.{2}/g).map(hex => parseInt(hex, 16) / 255);
    function luminance(rgb) {
        const [r, g, b] = rgb.map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }

    function contrast(background) {
        const base = channelsOf(background.base);
        const accent = channelsOf(background.accent);
        const alpha = background.pattern === "gradient" ? 1 : background.pattern === "solid" ? 0 : 1 / 3;
        const start = luminance(base);
        const end = luminance(base.map((value, i) => value * (1 - alpha) + accent[i] * alpha));
        return { light: (start + end) / 2 > 0.179, mixed: (start > 0.179) !== (end > 0.179) };
    }

    function apply(element, background) {
        if (!element) return;
        const valid = background && Object.hasOwn(styles, background.pattern) &&
            hexColor(background.base) && hexColor(background.accent);
        let color = "";
        let image = "";
        let size = "";
        if (valid) {
            color = background.base;
            const accent = background.accent;
            const softAccent = `${accent}55`;
            switch (background.pattern) {
                case "gradient":
                    image = `linear-gradient(${angleOf(background)}deg, ${color}, ${accent})`;
                    break;
                case "grid":
                    image = `linear-gradient(${softAccent} 1px, transparent 1px), linear-gradient(90deg, ${softAccent} 1px, transparent 1px)`;
                    size = "24px 24px";
                    break;
                case "dots":
                    image = `radial-gradient(circle, ${softAccent} 1.5px, transparent 1.5px)`;
                    size = "18px 18px";
                    break;
                case "stripes":
                    // A repeating gradient advances across the lines. The control points along them.
                    image = `repeating-linear-gradient(${(angleOf(background) + 90) % 360}deg, transparent 0 12px, ${softAccent} 12px 13px)`;
                    break;
            }
        }
        element.style.backgroundColor = color;
        element.style.backgroundImage = image;
        element.style.backgroundSize = size;
        if (element.classList.contains("dm-thread")) {
            const tone = valid && contrast(background);
            element.toggleAttribute("data-dark-backdrop", Boolean(tone && !tone.light));
            element.toggleAttribute("data-mixed-backdrop", Boolean(tone && tone.mixed));
        }
    }

    function colorControl(key, label, idPrefix) {
        const field = document.createElement("div");
        field.className = "group-chat-color";
        const id = `${idPrefix}-${key}`;
        field.innerHTML = `<label for="${id}-hex">${label}</label>
            <div class="group-chat-color-inputs">
                <button id="${id}" class="omexi-colour-swatch" type="button" aria-label="Choose ${label.toLowerCase()}" value="${defaults[key]}"></button>
                <input id="${id}-hex" type="text" aria-label="${label} hex value" value="${defaults[key]}" maxlength="7" spellcheck="false">
            </div>`;
        return { field, picker: field.querySelector("button"), hex: field.querySelector('input[type="text"]') };
    }

    function mount(container, { idPrefix = "group-chat", preview = null } = {}) {
        const editor = document.createElement("div");
        editor.className = "group-chat-background-form";
        editor.innerHTML = `<div class="group-chat-pattern-row">
                <div class="group-chat-pattern-field">
                    <label for="${idPrefix}-pattern">Background style</label>
                    <select id="${idPrefix}-pattern" data-group-chat-pattern>
                        <option value="default">Default</option>
                    </select>
                </div>
                <div class="group-chat-angle-field" data-group-chat-angle-field hidden>
                    <label for="${idPrefix}-angle">Angle</label>
                    <div class="group-chat-angle-control">
                        <span class="group-chat-angle-icon" aria-hidden="true"><span>↑</span></span>
                        <input id="${idPrefix}-angle" data-group-chat-angle type="number" min="0" max="359" step="1" aria-label="Angle in degrees">
                        <span aria-hidden="true">°</span>
                    </div>
                </div>
            </div>
            <div class="group-chat-colors"></div>
            ${preview ? "" : '<div class="group-chat-preview" data-group-chat-preview aria-label="Chat history background preview"><span>Preview</span></div>'}
            <p class="group-chat-background-status" role="status" hidden></p>`;
        const pattern = editor.querySelector("select");
        for (const [value, label] of Object.entries(styles)) pattern.add(new Option(label, value));
        const colors = { base: colorControl("base", "Base color", idPrefix), accent: colorControl("accent", "Accent color", idPrefix) };
        editor.querySelector(".group-chat-colors").append(colors.base.field, colors.accent.field);
        preview ||= editor.querySelector("[data-group-chat-preview]");
        const status = editor.querySelector("[role=status]");
        const angleField = editor.querySelector("[data-group-chat-angle-field]");
        const angleInput = editor.querySelector("[data-group-chat-angle]");
        const orientation = editor.querySelector(".group-chat-angle-icon");
        let angles = { ...defaultAngles };
        let selectedPattern = "default";
        let onChange;
        let saved = "null";
        let locked = false;

        function draft() {
            if (pattern.value === "default") return null;
            const base = colors.base.hex.value.trim().toUpperCase();
            const accent = pattern.value === "solid" ? colors.accent.picker.value.toUpperCase() : colors.accent.hex.value.trim().toUpperCase();
            if (!hexColor(base) || !hexColor(accent)) return undefined;
            const background = { pattern: pattern.value, base, accent };
            if (hasAngle(pattern.value)) {
                const angle = angleInput.valueAsNumber;
                if (!validAngle(angle)) return undefined;
                background.angle = angle;
            }
            return background;
        }

        function getChanges() {
            const background = draft();
            return {
                dirty: JSON.stringify(background) !== saved,
                valid: background !== undefined,
                background
            };
        }

        function sync() {
            const enabled = pattern.value !== "default";
            const usesAccent = enabled && pattern.value !== "solid";
            const usesAngle = hasAngle(pattern.value);
            const angle = angleInput.valueAsNumber;
            const badAngle = usesAngle && !validAngle(angle);
            colors.base.field.hidden = !enabled;
            colors.accent.field.hidden = !usesAccent;
            angleField.hidden = !usesAngle;
            angleInput.disabled = locked;
            angleInput.setAttribute("aria-invalid", String(badAngle));
            if (usesAngle && !badAngle) orientation.style.setProperty("--angle", `${angle}deg`);
            pattern.disabled = locked;
            for (const control of Object.values(colors)) {
                control.picker.disabled = locked;
                control.picker.style.setProperty("--swatch-colour", control.picker.value);
                control.hex.readOnly = locked;
                const invalid = !control.field.hidden && !hexColor(control.hex.value.trim());
                control.hex.setAttribute("aria-invalid", String(invalid));
            }
            const background = draft();
            if (background !== undefined) apply(preview, background);
            let message = "";
            if (badAngle) message = "Enter a whole angle from 0 to 359 degrees.";
            else if (background === undefined) message = "Use a six-digit hex color, such as #F6E7D9.";
            status.textContent = message;
            status.hidden = !message;
        }

        function change() {
            sync();
            onChange?.();
        }

        for (const control of Object.values(colors)) {
            control.picker.addEventListener("click", () => window.omexiColourPicker.openField(control.picker));
            control.picker.addEventListener("input", () => {
                control.hex.value = control.picker.value.toUpperCase();
                change();
            });
            control.hex.addEventListener("input", () => {
                const text = control.hex.value.trim();
                if (hexColor(text)) control.picker.value = text;
                change();
            });
        }
        angleInput.addEventListener("input", change);
        pattern.addEventListener("change", () => {
            if (hasAngle(selectedPattern)) angles[selectedPattern] = angleInput.value;
            selectedPattern = pattern.value;
            angleInput.value = angles[selectedPattern] ?? "";
            change();
        });
        container.append(editor);

        return {
            connect(listener) { onChange = listener; },
            getChanges,
            setLocked(value) { locked = Boolean(value); sync(); },
            load(background) {
                pattern.value = background && Object.hasOwn(styles, background.pattern) ? background.pattern : "default";
                selectedPattern = pattern.value;
                angles = { ...defaultAngles };
                if (hasAngle(selectedPattern)) angles[selectedPattern] = angleOf(background);
                angleInput.value = angles[selectedPattern] ?? "";
                locked = false;
                for (const [key, control] of Object.entries(colors)) {
                    const value = hexColor(background?.[key]) ? background[key] : defaults[key];
                    control.picker.value = value;
                    control.hex.value = value.toUpperCase();
                }
                saved = JSON.stringify(draft());
                change();
            }
        };
    }

    window.omexiGroupChatBackground = Object.freeze({ mount, apply, contrast });
})();
