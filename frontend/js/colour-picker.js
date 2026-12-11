(() => {
    "use strict";

    const clampUnit = (value) => Math.max(0, Math.min(1, value));

    function normalizeHex(value) {
        const hex = String(value || "").trim().replace(/^#/, "");
        if (/^[0-9a-f]{3}$/i.test(hex)) {
            return "#" + Array.from(hex.toUpperCase(), (channel) => channel.repeat(2)).join("");
        }
        return /^[0-9a-f]{6}$/i.test(hex) ? "#" + hex.toUpperCase() : "";
    }

    function hexToHsv(hex) {
        const [r, g, b] = hex.slice(1).match(/../g).map((pair) => parseInt(pair, 16) / 255);
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const delta = max - min;
        let sector = 0;
        if (delta > 0) {
            if (max === r) sector = (g - b) / delta;
            else if (max === g) sector = (b - r) / delta + 2;
            else sector = (r - g) / delta + 4;
        }
        return { h: (sector * 60 + 360) % 360, s: max ? delta / max : 0, v: max };
    }

    function hsvToHex({ h, s, v }) {
        const channel = (offset) => {
            const sector = (offset + h / 60) % 6;
            const value = v - v * s * Math.max(0, Math.min(sector, 4 - sector, 1));
            return Math.round(value * 255).toString(16).padStart(2, "0");
        };
        return ("#" + channel(5) + channel(3) + channel(1)).toUpperCase();
    }

    const dialog = document.createElement("dialog");
    dialog.className = "omexi-colour-dialog";
    dialog.setAttribute("aria-labelledby", "omexi-colour-title");
    dialog.innerHTML = `
        <form class="omexi-colour-form">
            <header class="omexi-colour-header">
                <h2 id="omexi-colour-title">Choose colour</h2>
                <button class="omexi-colour-close" type="button" data-colour-dismiss aria-label="Close colour picker">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
                </button>
            </header>
            <div class="omexi-colour-body">
                <div class="omexi-colour-workspace">
                    <div class="omexi-colour-plane" aria-hidden="true"><span></span></div>
                    <label class="omexi-colour-hue" for="omexi-colour-hue">
                        <span>Hue <span data-colour-readout="hue" aria-hidden="true"></span></span>
                        <input id="omexi-colour-hue" type="range" min="0" max="359" step="1">
                    </label>
                </div>
                <div class="omexi-colour-controls">
                    <div class="omexi-colour-samples">
                        <div><span data-colour-original aria-hidden="true"></span>Current</div>
                        <div><span data-colour-preview aria-hidden="true"></span>New</div>
                    </div>
                    <label for="omexi-colour-hex">Hex colour</label>
                    <input id="omexi-colour-hex" type="text" maxlength="7" autocomplete="off" spellcheck="false" aria-describedby="omexi-colour-error">
                    <p class="omexi-colour-error" id="omexi-colour-error" role="status" hidden>Enter a 3- or 6-digit hex colour.</p>
                    <label for="omexi-colour-saturation">
                        <span>Saturation <span data-colour-readout="saturation" aria-hidden="true"></span></span>
                        <input id="omexi-colour-saturation" type="range" min="0" max="100" step="1">
                    </label>
                    <label for="omexi-colour-brightness">
                        <span>Brightness <span data-colour-readout="brightness" aria-hidden="true"></span></span>
                        <input id="omexi-colour-brightness" type="range" min="0" max="100" step="1">
                    </label>
                </div>
            </div>
            <footer class="omexi-colour-actions">
                <button type="button" data-colour-dismiss>Cancel</button>
                <button class="omexi-colour-use" type="submit">Use colour</button>
            </footer>
        </form>`;
    document.body.append(dialog);

    const title = dialog.querySelector("h2");
    const plane = dialog.querySelector(".omexi-colour-plane");
    const original = dialog.querySelector("[data-colour-original]");
    const preview = dialog.querySelector("[data-colour-preview]");
    const hexInput = dialog.querySelector("#omexi-colour-hex");
    const error = dialog.querySelector(".omexi-colour-error");
    const submit = dialog.querySelector('button[type="submit"]');
    const ranges = ["hue", "saturation", "brightness"].map((name) => {
        const id = `omexi-colour-${name}`;
        return { input: dialog.querySelector(`#${id}`), readout: dialog.querySelector(`[data-colour-readout="${name}"]`) };
    });

    let hsv = { h: 0, s: 0, v: 1 };
    let session;
    let pointerId = null;

    function sync({ keepHex = false } = {}) {
        const hex = hsvToHex(hsv);
        if (!keepHex) hexInput.value = hex;
        const invalid = !normalizeHex(hexInput.value);
        hexInput.setAttribute("aria-invalid", String(invalid));
        error.hidden = !invalid;
        submit.disabled = invalid;
        dialog.style.setProperty("--picker-hue", hsv.h);
        plane.style.setProperty("--picker-x", `${hsv.s * 100}%`);
        plane.style.setProperty("--picker-y", `${(1 - hsv.v) * 100}%`);
        preview.style.backgroundColor = hex;

        const values = [Math.min(359, Math.round(hsv.h)), Math.round(hsv.s * 100), Math.round(hsv.v * 100)];
        ranges.forEach(({ input, readout }, index) => {
            input.value = String(values[index]);
            readout.textContent = `${values[index]}${index === 0 ? "°" : "%"}`;
        });
    }

    function setHex(value, retainHue = false) {
        const colour = hexToHsv(value);
        if (retainHue && !colour.s) colour.h = hsv.h;
        hsv = colour;
    }

    function close(use = false) {
        if (!session) return;
        const previous = session;
        const hex = normalizeHex(hexInput.value);
        session = null;
        pointerId = null;
        dialog.close();
        try {
            if (use && hex) previous.onUse(hex);
        } finally {
            if (previous.trigger?.isConnected) previous.trigger.focus({ preventScroll: true });
        }
    }

    function open({ trigger, value, label = "Choose colour", onUse }) {
        if (dialog.open) return;
        const hex = normalizeHex(value) || "#FFFFFF";
        session = { trigger, onUse };
        title.textContent = label;
        original.style.backgroundColor = hex;
        setHex(hex);
        sync();
        dialog.showModal();
        hexInput.focus({ preventScroll: true });
        hexInput.select();
    }

    function updateFromPlane(event) {
        const bounds = plane.getBoundingClientRect();
        hsv.s = clampUnit((event.clientX - bounds.left) / bounds.width);
        hsv.v = 1 - clampUnit((event.clientY - bounds.top) / bounds.height);
        sync();
    }

    plane.addEventListener("pointerdown", (event) => {
        if (event.button !== 0 || pointerId !== null) return;
        pointerId = event.pointerId;
        plane.setPointerCapture(pointerId);
        updateFromPlane(event);
    });
    plane.addEventListener("pointermove", (event) => {
        if (event.pointerId === pointerId) updateFromPlane(event);
    });
    plane.addEventListener("lostpointercapture", (event) => {
        if (event.pointerId === pointerId) pointerId = null;
    });

    ranges.forEach(({ input }, index) => {
        const [channel, divisor] = [["h", 1], ["s", 100], ["v", 100]][index];
        input.addEventListener("input", () => {
            hsv[channel] = input.valueAsNumber / divisor;
            sync();
        });
    });
    hexInput.addEventListener("input", () => {
        const hex = normalizeHex(hexInput.value);
        if (hex) setHex(hex, true);
        sync({ keepHex: true });
    });

    dialog.querySelector("form").addEventListener("submit", (event) => {
        event.preventDefault();
        if (!submit.disabled) close(true);
    });
    dialog.querySelectorAll("[data-colour-dismiss]").forEach((button) => {
        button.addEventListener("click", () => close());
    });
    dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        close();
    });
    dialog.addEventListener("keydown", (event) => {
        // The underlying settings screen has its own keyboard shortcuts.
        event.stopPropagation();
        if (event.key === "Escape") {
            event.preventDefault();
            close();
        }
    });
    dialog.addEventListener("click", (event) => {
        if (event.target === dialog) close();
    });

    function openField(trigger, field = trigger) {
        if (trigger.disabled || field.disabled) return;
        open({
            trigger,
            value: field.value,
            label: trigger.getAttribute("aria-label") || trigger.title || "Choose colour",
            onUse(value) {
                if (!field.isConnected || field.disabled) return;
                field.value = value;
                field.dispatchEvent(new Event("input", { bubbles: true }));
            }
        });
    }

    function dismissWithin(container) {
        if (session && container?.contains(session.trigger)) close();
    }

    window.omexiColourPicker = Object.freeze({ openField, dismissWithin });
})();
