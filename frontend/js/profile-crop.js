(() => {
    "use strict";

    const limit = 4 * 1024 * 1024;
    const accepted = ["image/png", "image/jpeg", "image/webp", "image/gif"];
    const dialog = document.createElement("dialog");
    dialog.className = "profile-crop-dialog";
    dialog.dataset.profileCropDialog = "";
    dialog.setAttribute("aria-labelledby", "profile-crop-title");
    dialog.innerHTML = `
        <header class="profile-crop-header">
            <h2 id="profile-crop-title"></h2>
            <button type="button" data-profile-crop-cancel class="omexi-close-button profile-crop-close" aria-label="Close image editor"></button>
        </header>
        <div class="profile-crop-body">
            <div class="profile-crop-sources">
                <button type="button" data-choose-image>Choose file</button>
                <input type="file" accept="${accepted.join(",")}" data-group-media-file hidden>
                <input type="url" aria-label="Image URL" placeholder="Paste an image URL" data-group-media-link>
                <button type="button" data-group-media-load>Load</button>
            </div>
            <div class="profile-crop-artboard">
                <p data-image-placeholder>Drop or paste an image here<br>PNG, JPEG, GIF or WebP</p>
                <div class="profile-crop-stage" data-profile-crop-stage hidden>
                    <img alt="" data-group-media-preview>
                    <button type="button" class="profile-crop-box" aria-label="Move crop area" aria-describedby="profile-crop-guide"></button>
                </div>
            </div>
            <div class="profile-crop-summary">
                <span data-crop-dimensions></span>
                <output data-crop-bytes role="status"></output>
            </div>
            <p class="profile-crop-guide" id="profile-crop-guide">Drag the outline or use the arrow keys to move it.</p>
            <label class="profile-crop-control" data-profile-crop-size-control>
                <span>Crop size</span>
                <input class="profile-crop-range" type="range" data-profile-crop-size min="2" max="100" step="1">
                <output data-profile-crop-size-output></output>
            </label>
            <label class="profile-crop-control" data-output-scale-control hidden>
                <span>Resolution</span>
                <input class="profile-crop-range" type="range" data-output-scale min="1" max="100" step="1">
                <output data-output-scale-label></output>
            </label>
            <label class="profile-crop-control" data-profile-crop-radius-control hidden>
                <span>Corner radius</span>
                <input class="profile-crop-range" type="range" data-profile-crop-radius min="0" max="50" step="1">
                <output data-profile-crop-radius-output></output>
            </label>
            <label class="profile-crop-privacy" hidden>
                <input type="checkbox" data-crop-only>
                <span>Save only the crop</span>
                <span data-crop-privacy-help></span>
            </label>
        </div>
        <footer class="profile-crop-actions">
            <button type="button" data-profile-crop-reset>Reset crop</button>
            <button type="button" data-profile-crop-cancel>Cancel</button>
            <button type="button" data-profile-crop-use data-group-media-apply>Use image</button>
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
    const choose = dialog.querySelector("[data-choose-image]");
    const upload = dialog.querySelector("[data-group-media-file]");
    const link = dialog.querySelector("[data-group-media-link]");
    const load = dialog.querySelector("[data-group-media-load]");
    const reset = dialog.querySelector("[data-profile-crop-reset]");
    const placeholder = dialog.querySelector("[data-image-placeholder]");
    const sizeControl = dialog.querySelector("[data-profile-crop-size-control]");
    const guide = dialog.querySelector(".profile-crop-guide");
    const resolution = dialog.querySelector("[data-output-scale]");
    const resolutionLabel = dialog.querySelector("[data-output-scale-label]");
    const resolutionControl = dialog.querySelector("[data-output-scale-control]");
    const dimensions = dialog.querySelector("[data-crop-dimensions]");
    const status = dialog.querySelector("[data-crop-bytes]");
    const cropOnly = dialog.querySelector("[data-crop-only]");
    const privacyControl = cropOnly.closest("label");
    const privacyHelp = privacyControl.querySelector("[data-crop-privacy-help]");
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
        scheduleOutput();
    }

    function report(text, error = false) {
        status.value = text;
        dialog.classList.toggle("is-over-limit", error);
    }

    function clearOutput() {
        clearTimeout(session.timer);
        session.worker?.terminate();
        session.worker = null;
        session.rect = null;
        session.result = null;
        use.disabled = true;
    }

    function clearSource() {
        clearOutput();
        session.request?.abort();
        if (session.objectUrl) URL.revokeObjectURL(session.objectUrl);
        session.objectUrl = "";
        session.crop = null;
        drag = null;
        dimensions.textContent = "";
        stage.hidden = guide.hidden = sizeControl.hidden = radiusControl.hidden = resolutionControl.hidden = privacyControl.hidden = true;
        placeholder.hidden = false;
        image.removeAttribute("src");
        reset.disabled = true;
        report("Up to 4 MB after cropping");
    }

    function close(result = null) {
        if (!session) return;
        const { resolve, trigger } = session;
        clearSource();
        session = null;
        dialog.classList.remove("is-open", "is-dragging");
        dialog.close();
        resolve(result);
        if (trigger?.isConnected && !trigger.disabled) trigger.focus({ preventScroll: true });
    }

    function dataUrl(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error("Could not read the image."));
            reader.readAsDataURL(blob);
        });
    }

    function showResult(rect, { size, blob, error }, keepCrop = false) {
        if (session?.rect !== rect) return;
        if (error) return report(error, true);
        const label = size < 1024 * 1024 ? Math.ceil(size / 1024) + " KB" : (size / 1048576).toFixed(2) + " MB";
        if (size > limit) return report(label + " · Over 4 MB. Reduce the crop or resolution.", true);
        session.result = { blob, keepCrop };
        use.disabled = false;
        report((keepCrop ? "Original · " : "Cropped · ") + label + " / 4 MB");
    }

    function encode(rect) {
        if (session?.rect !== rect) return;
        const { file, mode } = session;
        const failure = () => showResult(rect, { error: "Could not process this crop. Try a lower resolution." });
        try {
            if (file.type === "image/gif") {
                const worker = session.worker = new Worker("/js/gif-crop-worker.js?v=1");
                worker.onmessage = ({ data }) => {
                    worker.terminate();
                    showResult(rect, data);
                };
                worker.onerror = () => { worker.terminate(); failure(); };
                worker.postMessage({ file, rect, limit });
                return;
            }
            const canvas = document.createElement("canvas");
            canvas.width = rect.width;
            canvas.height = rect.height;
            const ctx = canvas.getContext("2d");
            ctx.imageSmoothingQuality = "high";
            ctx.drawImage(image, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.width, rect.height);
            canvas.toBlob((blob) => {
                if (!blob) failure();
                else showResult(rect, { size: blob.size, blob });
            }, mode === "server" ? "image/png" : file.type, .94);
        } catch {
            failure();
        }
    }

    function scheduleOutput() {
        const { file, mode, crop } = session;
        const w = Math.max(1, Math.round(image.naturalWidth * crop.w));
        const h = Math.max(1, Math.round(image.naturalHeight * crop.h));
        const scale = resolution.valueAsNumber;
        syncRange(resolution, resolutionLabel, scale, scale + "%");
        const serverEdge = file.type === "image/gif" ? Math.min(w, 192) : 192;
        const factor = scale / 100 * (mode === "server" ? serverEdge / w : 1);
        const rect = {
            x: clamp(Math.round(image.naturalWidth * crop.x), image.naturalWidth - w),
            y: clamp(Math.round(image.naturalHeight * crop.y), image.naturalHeight - h),
            w, h, width: Math.max(1, Math.round(w * factor)), height: Math.max(1, Math.round(h * factor))
        };
        if (session.rect && Object.keys(rect).every((key) => session.rect[key] === rect[key])) return;
        clearOutput();
        session.rect = rect;
        dimensions.textContent = session.aspect + "∶1 · " + rect.width + " × " + rect.height;
        // Preserve the editable original when it already fits. Larger images
        // are physically cropped and the exact resulting blob goes to Save.
        if (!cropOnly.checked) {
            return showResult(rect, { size: file.size, blob: file }, true);
        }
        report("Checking image size…");
        session.timer = setTimeout(() => encode(rect), 180);
    }

    function syncPrivacy() {
        const { file, mode } = session;
        privacyHelp.textContent = cropOnly.checked
            ? "Only the crop rectangle will be uploaded."
            : "The full original will be shared so you can recrop later.";
        resolutionControl.hidden = !cropOnly.checked || (mode === "server" && file.type !== "image/gif");
        resolution.value = 100;
    }

    async function selectSource({ file, url, crop, saved = false }) {
        clearSource();
        const request = session.request = new AbortController();
        const current = () => session?.request === request;
        report("Loading image…");
        try {
            if (!file) {
                const location = new URL(url, saved ? document.baseURI : undefined);
                if (!["https:", "http:", "data:"].includes(location.protocol)) throw new Error();
                const response = await fetch(location, {
                    signal: request.signal, referrerPolicy: "no-referrer",
                    credentials: saved && session.mode === "profile" ? "same-origin" : "omit"
                });
                if (!response.ok) throw new Error();
                file = await response.blob();
            }
            if (!current()) return;
            if (!accepted.includes(file.type)) return report("Choose a PNG, JPEG, GIF or WebP image.", true);
            const source = session.mode === "group" && file.size <= limit
                ? await dataUrl(file) : (session.objectUrl = URL.createObjectURL(file));
            if (!current()) return;
            image.src = source;
            await image.decode();
            if (!current()) return;
            const { aspect, isAvatar } = session;
            const ratio = image.naturalWidth / image.naturalHeight;
            const maxWidth = Math.min(1, aspect / ratio);
            const maxHeight = Math.min(1, ratio / aspect);
            Object.assign(session, { file, saved, maxWidth, maxHeight });
            placeholder.hidden = true;
            stage.hidden = guide.hidden = sizeControl.hidden = reset.disabled = false;
            radiusControl.hidden = !isAvatar;
            privacyControl.hidden = file.size > limit || session.mode === "server";
            cropOnly.checked = privacyControl.hidden;
            syncPrivacy();
            stage.style.setProperty("--crop-image-ratio", ratio);
            const fraction = crop ? Math.max(.02, Math.min(1, crop.w / maxWidth, crop.h / maxHeight)) : 1;
            resize(fraction, crop ? crop.x + crop.w / 2 : .5, crop ? crop.y + crop.h / 2 : .5);
            box.focus({ preventScroll: true });
        } catch {
            if (current()) report(url ? "Could not import this link. Save the image and choose the file." : "Could not open this image.", true);
        }
    }

    function open({ mode = "profile", kind, file, url, crop, radius = crop?.radius ?? 50, trigger }) {
        close();
        const aspect = kind === "banner" ? (mode === "group" ? 3 : 4) : 1;
        return new Promise((resolve) => {
            session = { resolve, trigger, mode, aspect, isAvatar: kind === "avatar", radius: Number.isInteger(radius) ? clamp(radius, 50) : 50 };
            clearSource();
            link.value = "";
            title.textContent = "Choose " + (mode === "profile" ? "" : mode + " ") + kind;
            dialog.classList.add("is-open");
            dialog.toggleAttribute("data-group-media-modal", mode === "group");
            dialog.showModal();
            choose.focus({ preventScroll: true });
            if (file || url) void selectSource({ file, url, crop, saved: !file });
        });
    }

    choose.addEventListener("click", () => upload.click());
    upload.addEventListener("change", () => {
        const file = upload.files[0];
        upload.value = "";
        if (file) void selectSource({ file });
    });
    load.addEventListener("click", () => void selectSource({ url: link.value.trim() }));
    link.addEventListener("keydown", (event) => {
        if (event.key === "Enter") { event.preventDefault(); load.click(); }
    });
    dialog.addEventListener("dragover", (event) => {
        event.preventDefault();
        dialog.classList.add("is-dragging");
    });
    dialog.addEventListener("dragleave", (event) => {
        if (!dialog.contains(event.relatedTarget)) dialog.classList.remove("is-dragging");
    });
    for (const action of ["paste", "drop"]) dialog.addEventListener(action, (event) => {
        dialog.classList.remove("is-dragging");
        const file = (event.clipboardData || event.dataTransfer)?.files[0];
        if (file || event.type === "drop") event.preventDefault();
        if (file) void selectSource({ file });
    });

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
    resolution.addEventListener("input", scheduleOutput);
    cropOnly.addEventListener("change", () => {
        clearOutput();
        syncPrivacy();
        scheduleOutput();
    });
    reset.addEventListener("click", () => {
        session.radius = 50;
        resolution.value = 100;
        resize(1, .5, .5);
    });
    dialog.querySelectorAll("[data-profile-crop-cancel]").forEach((button) => button.addEventListener("click", () => close()));
    use.addEventListener("click", async () => {
        if (!session?.result) return;
        const { result, saved, isAvatar, mode, radius, rect } = session;
        const crop = result.keepCrop ? { ...session.crop } : { x: 0, y: 0, w: 1, h: 1 };
        if (isAvatar) crop.radius = radius;
        if (mode === "profile") return close({ crop, file: saved && result.keepCrop ? null : result.blob });
        use.disabled = true;
        try {
            const url = result.keepCrop && image.src.startsWith("data:") ? image.src : await dataUrl(result.blob);
            if (session?.rect === rect) close({ crop: result.keepCrop ? crop : null, url });
        } catch (error) {
            if (session?.rect === rect) report(error.message, true);
        }
    });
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
