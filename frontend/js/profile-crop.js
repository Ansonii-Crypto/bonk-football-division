(() => {
    "use strict";

    const dialog = document.createElement("dialog");
    dialog.className = "profile-crop-dialog";
    dialog.dataset.profileCropDialog = "";
    dialog.setAttribute("aria-labelledby", "profile-crop-title");
    dialog.innerHTML = `
        <header class="profile-crop-header">
            <h2 id="profile-crop-title"></h2>
            <button type="button" data-profile-crop-cancel class="profile-crop-close" aria-label="Close image editor">×</button>
        </header>
        <div class="profile-crop-body">
            <p class="profile-crop-guide" id="profile-crop-guide">Drag the outline or use the arrow keys to move it. Use Crop size to resize it.</p>
            <div class="profile-crop-artboard">
                <div class="profile-crop-stage" data-profile-crop-stage>
                    <img alt="">
                    <button type="button" class="profile-crop-box" aria-label="Move crop area" aria-describedby="profile-crop-guide"></button>
                </div>
            </div>
            <label class="profile-crop-control">
                <span>Crop size</span>
                <input class="profile-crop-range" type="range" data-profile-crop-size min="2" max="100" step="1">
                <output data-profile-crop-size-output></output>
            </label>
            <label class="profile-crop-control" data-profile-crop-radius-control hidden>
                <span>Corner radius</span>
                <input class="profile-crop-range" type="range" data-profile-crop-radius min="0" max="50" step="1">
                <output data-profile-crop-radius-output></output>
            </label>
        </div>
        <footer class="profile-crop-actions">
            <button type="button" data-profile-crop-reset>Reset crop</button>
            <button type="button" data-profile-crop-cancel>Cancel</button>
            <button type="button" data-profile-crop-use>Use crop</button>
        </footer>
    `;
    document.body.appendChild(dialog);
    const title = dialog.querySelector("h2");
    const stage = dialog.querySelector("[data-profile-crop-stage]");
    const image = stage.querySelector("img");
    const box = stage.querySelector("button");
    const size = dialog.querySelector("[data-profile-crop-size]");
    const sizeOutput = dialog.querySelector("[data-profile-crop-size-output]");
    const radiusControl = dialog.querySelector("[data-profile-crop-radius-control]");
    const radiusInput = dialog.querySelector("[data-profile-crop-radius]");
    const radiusOutput = dialog.querySelector("[data-profile-crop-radius-output]");
    const use = dialog.querySelector("[data-profile-crop-use]");
    let session;
    let drag;

    const clamp = (value, max) => Math.max(0, Math.min(value, max));

    function position(x, y) {
        const { crop } = session;
        crop.x = clamp(x, 1 - crop.w);
        crop.y = clamp(y, 1 - crop.h);
        sync();
    }

    function resize(fraction, centerX, centerY) {
        const w = session.maxWidth * fraction;
        const h = session.maxHeight * fraction;
        session.crop = { x: 0, y: 0, w, h };
        position(centerX - w / 2, centerY - h / 2);
    }

    function syncRange(input, output, value, text, accessibleText = text) {
        const progress = (value - Number(input.min)) / (Number(input.max) - Number(input.min));
        input.value = String(value);
        input.style.setProperty("--profile-crop-progress", `${progress * 100}%`);
        input.setAttribute("aria-valuetext", accessibleText);
        output.value = text;
    }

    function sync() {
        const { x, y, w, h } = session.crop;
        const percent = Math.round(w / session.maxWidth * 100);
        Object.assign(box.style, {
            left: `${x * 100}%`, top: `${y * 100}%`,
            width: `${w * 100}%`, height: `${h * 100}%`,
            borderRadius: session.isAvatar ? `${session.radius}%` : ""
        });
        syncRange(size, sizeOutput, percent, `${percent}%`, `${percent} percent`);
        if (session.isAvatar) {
            const { radius } = session;
            if (radius === 0) syncRange(radiusInput, radiusOutput, radius, "Square");
            else if (radius === 50) syncRange(radiusInput, radiusOutput, radius, "Circle");
            else syncRange(radiusInput, radiusOutput, radius, `${radius}%`, `${radius} percent`);
        }
    }

    function close(crop = null) {
        if (!session) return;
        const { resolve, trigger } = session;
        session = null;
        drag = null;
        dialog.close();
        image.removeAttribute("src");
        resolve(crop);
        if (trigger?.isConnected && !trigger.disabled) trigger.focus({ preventScroll: true });
    }

    function open({ kind, url, width, height, crop, radius = crop?.radius ?? 50, trigger }) {
        const imageRatio = width / height;
        const isAvatar = kind === "avatar";
        const aspect = isAvatar ? 1 : 4;
        const maxWidth = Math.min(1, aspect / imageRatio);
        const maxHeight = Math.min(1, imageRatio / aspect);
        return new Promise((resolve) => {
            session = { resolve, trigger, maxWidth, maxHeight, isAvatar, radius: Number.isInteger(radius) ? clamp(radius, 50) : 50 };
            radiusControl.hidden = !isAvatar;
            title.textContent = isAvatar ? "Crop avatar" : "Crop banner";
            image.src = url;
            stage.style.setProperty("--crop-image-ratio", imageRatio);
            const fraction = crop ? Math.max(.02, Math.min(1, crop.w / maxWidth, crop.h / maxHeight)) : 1;
            resize(fraction, crop ? crop.x + crop.w / 2 : .5, crop ? crop.y + crop.h / 2 : .5);
            dialog.showModal();
            box.focus({ preventScroll: true });
        });
    }

    stage.addEventListener("pointerdown", (event) => {
        if (!session || event.button !== 0 || drag) return;
        const bounds = stage.getBoundingClientRect();
        if (!bounds.width || !bounds.height) return;
        const { crop } = session;
        if (event.target !== box) {
            position((event.clientX - bounds.left) / bounds.width - crop.w / 2,
                (event.clientY - bounds.top) / bounds.height - crop.h / 2);
        }
        drag = { id: event.pointerId, clientX: event.clientX, clientY: event.clientY, x: crop.x, y: crop.y, bounds };
        stage.setPointerCapture(event.pointerId);
    });

    stage.addEventListener("pointermove", (event) => {
        if (event.pointerId !== drag?.id) return;
        position(drag.x + (event.clientX - drag.clientX) / drag.bounds.width,
            drag.y + (event.clientY - drag.clientY) / drag.bounds.height);
    });

    stage.addEventListener("lostpointercapture", (event) => {
        if (event.pointerId === drag?.id) drag = null;
    });

    box.addEventListener("keydown", (event) => {
        if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
        const { x, y } = session.crop;
        const step = event.shiftKey ? .05 : .01;
        const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
        const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
        event.preventDefault();
        position(x + dx, y + dy);
    });

    size.addEventListener("input", () => {
        const { x, y, w, h } = session.crop;
        resize(size.valueAsNumber / 100, x + w / 2, y + h / 2);
    });
    radiusInput.addEventListener("input", () => {
        session.radius = radiusInput.valueAsNumber;
        sync();
    });
    dialog.querySelector("[data-profile-crop-reset]").addEventListener("click", () => {
        session.radius = 50;
        resize(1, .5, .5);
    });
    dialog.querySelectorAll("[data-profile-crop-cancel]").forEach((button) => button.addEventListener("click", () => close()));
    use.addEventListener("click", () => close(session.isAvatar ? { ...session.crop, radius: session.radius } : session.crop));
    dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        close();
    });
    dialog.addEventListener("keydown", (event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
            event.preventDefault();
            close();
        }
    });

    window.omexiProfileCrop = Object.freeze({ open, close });
})();
