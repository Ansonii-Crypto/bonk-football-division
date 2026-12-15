/* Account settings presentation. Profile and colour drafts live in the app. */
(() => {
    "use strict";

    const modal = document.querySelector("[data-user-settings-modal]");
    if (!modal) return;

    const presetHost = modal.querySelector("[data-user-settings-palettes]");
    const avatarInitials = document.querySelectorAll("[data-account-avatar], [data-user-settings-avatar-initials]");
    const savedAvatarImage = modal.querySelector("[data-user-settings-avatar-image]");
    const draftAvatarImage = modal.querySelector("[data-user-settings-avatar-preview]");
    const handle = modal.querySelector("[data-user-settings-identity]");
    const categories = modal.querySelector(".user-settings-tabs");
    const shortcuts = modal.querySelector("[data-user-settings-shortcuts]");
    const content = modal.querySelector(".user-settings-content");
    const paletteButtons = new Map();
    const mediaStatus = modal.querySelector("[data-user-media-status]");
    const mediaPreview = modal.querySelector(".user-settings-media-preview");
    const media = Object.fromEntries(["avatar", "banner"].map((kind) => [kind, {
        upload: modal.querySelector(`[data-user-media-upload="${kind}"]`),
        editCrop: modal.querySelector(`[data-user-media-crop="${kind}"]`),
        remove: modal.querySelector(`[data-user-media-remove="${kind}"]`),
        url: "",
        crop: null,
        type: "",
        draft: null
    }]));
    let mediaApi;
    let mediaPreparing = false;
    let mediaLocked = false;
    let mediaRevision = 0;
    let needsMediaRefresh = false;
    let publishedAvatar = JSON.stringify({ url: "", type: "", crop: null });
    let opener = null;

    const palettes = {
        Omexi: ["#F8F5EF", "#D87A52", "#B3613F", "#1B1C1F", "#3F85FF"],
        Ocean: ["#EEF7FA", "#5392AD", "#1B627F", "#173544", "#74BEC9"],
        Forest: ["#F1F5EB", "#76995F", "#426842", "#213721", "#ADC687"],
        Dusk: ["#F6F0FA", "#9D81B1", "#694F83", "#352743", "#BF9BC6"]
    };

    const compact = window.matchMedia("(max-width: 760px)");
    function syncOrientation() {
        categories.setAttribute("aria-orientation", compact.matches ? "horizontal" : "vertical");
    }
    compact.addEventListener("change", syncOrientation);
    syncOrientation();

    function jumpTo(target) {
        const control = target.querySelector("input") || target;
        if (control.tabIndex < 0) control.tabIndex = -1;
        const focus = () => control.focus({ preventScroll: true });
        // Validation can point to a field that stays locked until saving finishes.
        if (control.disabled) requestAnimationFrame(focus);
        else focus();
        target.scrollIntoView({ block: "start" });
    }

    function showCategory(panel, target) {
        // Keep new section shortcuts in sync with the panel's reading order.
        shortcuts.replaceChildren(...Array.from(panel.querySelectorAll("[data-settings-section]"), section => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = section.dataset.settingsSection;
            button.setAttribute("aria-controls", section.id);
            button.addEventListener("click", () => jumpTo(section));
            return button;
        }));
        if (target) jumpTo(target);
        else content.scrollTop = 0;
    }

    function bindPalettes(select) {
        if (!presetHost || paletteButtons.size) return;
        for (const [name, colors] of Object.entries(palettes)) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "user-settings-palette-option";
            button.setAttribute("aria-pressed", "false");
            const swatches = document.createElement("span");
            swatches.className = "user-settings-palette-swatches";
            swatches.setAttribute("aria-hidden", "true");
            for (const color of colors) {
                const swatch = document.createElement("span");
                swatch.style.backgroundColor = color;
                swatches.append(swatch);
            }
            const label = document.createElement("span");
            label.textContent = name;
            button.append(swatches, label);
            button.addEventListener("click", () => select(colors));
            paletteButtons.set(name, button);
            presetHost.append(button);
        }
    }

    function syncPalette(colors) {
        for (const [name, button] of paletteButtons) {
            const isSelected = palettes[name].every((color, index) => color === colors[index]?.toUpperCase());
            button.setAttribute("aria-pressed", String(isSelected));
        }
    }

    function syncIdentity({ name, username, discriminator }) {
        const identity = [username || name, discriminator].filter(Boolean).join("#");
        if (handle) handle.textContent = identity;
        const words = (name || username || "").trim().split(/\s+/).filter(Boolean);
        const initials = words.length > 1
            ? words.slice(0, 2).map((word) => Array.from(word)[0]).join("")
            : Array.from(words[0] || "?").slice(0, 2).join("");
        for (const avatar of avatarInitials) avatar.textContent = initials.toUpperCase();
    }

    for (const image of [savedAvatarImage, draftAvatarImage]) {
        image.addEventListener("load", () => { image.hidden = !image.naturalWidth; });
        image.addEventListener("error", () => { image.hidden = true; });
    }

    function applyAvatarRadius(element, prefix, radius = 50) {
        element.style.setProperty(`--${prefix}-avatar-radius`, `${radius}%`);
        element.style.setProperty(`--${prefix}-avatar-clip`, radius === 50 ? "circle(50%)" : `inset(0 round ${radius}%)`);
    }

    function showAvatar(image, url, crop) {
        applyAvatarRadius(image.parentElement, "profile", crop?.radius);
        image.classList.toggle("is-cropped", Boolean(crop));
        if (crop) {
            image.style.setProperty("--profile-avatar-left", `${-100 * crop.x / crop.w}%`);
            image.style.setProperty("--profile-avatar-top", `${-100 * crop.y / crop.h}%`);
            image.style.setProperty("--profile-avatar-width", `${100 / crop.w}%`);
            image.style.setProperty("--profile-avatar-height", `${100 / crop.h}%`);
        }
        if ((image.getAttribute("src") || "") === url) return;
        image.hidden = true;
        if (url) image.src = url;
        else image.removeAttribute("src");
    }

    function cropBackground(crop) {
        if (!crop) return { size: "cover", position: "center" };
        const x = crop.w >= 1 ? 50 : 100 * crop.x / (1 - crop.w);
        const y = crop.h >= 1 ? 50 : 100 * crop.y / (1 - crop.h);
        return { size: `${100 / crop.w}% ${100 / crop.h}%`, position: `${x}% ${y}%` };
    }

    function getAvatar() {
        const { url, type, crop } = media.avatar;
        return { url, type, crop };
    }

    function syncMedia() {
        for (const [kind, item] of Object.entries(media)) {
            const { url: previewUrl, crop: previewCrop } = item.draft || item;
            item.upload.disabled = !mediaApi || mediaPreparing || mediaLocked;
            item.remove.disabled = item.upload.disabled;
            item.editCrop.disabled = item.upload.disabled;
            item.remove.hidden = !previewUrl;
            item.editCrop.hidden = !previewUrl;
            item.upload.textContent = `${previewUrl ? "Change" : "Upload"} ${kind}`;
            if (kind === "avatar") {
                showAvatar(savedAvatarImage, item.url, item.crop);
                showAvatar(draftAvatarImage, previewUrl, previewCrop);
                applyAvatarRadius(document.body, "account", item.crop?.radius);
            } else {
                mediaPreview.classList.toggle("has-profile-banner-preview", Boolean(previewUrl));
                mediaPreview.style.setProperty("--profile-banner-preview", previewUrl ? `url("${previewUrl}")` : "");
                const paint = cropBackground(previewCrop);
                mediaPreview.style.setProperty("--profile-banner-size", paint.size);
                mediaPreview.style.setProperty("--profile-banner-position", paint.position);
            }
            document.body.classList.toggle(`has-account-${kind}`, Boolean(item.url));
            document.body.style.setProperty(`--account-${kind}-image`, item.url ? `url("${item.url}")` : "");
            const paint = cropBackground(item.crop);
            document.body.style.setProperty(`--account-${kind}-size`, paint.size);
            document.body.style.setProperty(`--account-${kind}-position`, paint.position);
        }
        const avatar = getAvatar();
        const signature = JSON.stringify(avatar);
        if (signature !== publishedAvatar) {
            publishedAvatar = signature;
            window.dispatchEvent(new CustomEvent("profile-avatar-change", { detail: avatar }));
        }
    }

    function reportMedia(text, error = false) {
        mediaStatus.textContent = text;
        mediaStatus.toggleAttribute("data-error", error);
    }

    function clearMediaDraft(item) {
        if (item.draft?.file) URL.revokeObjectURL(item.draft.url);
        item.draft = null;
    }

    function resetMediaDrafts() {
        mediaRevision += 1;
        window.omexiProfileCrop.close();
        mediaPreparing = false;
        for (const item of Object.values(media)) clearMediaDraft(item);
        reportMedia("");
        syncMedia();
    }

    function showPendingMedia() {
        const pending = Object.values(media).some((item) => item.draft);
        reportMedia(pending ? "Image changes are pending. Use Save changes to apply them." : "");
        syncMedia();
    }

    function removeMedia(kind) {
        if (mediaPreparing || mediaLocked || !mediaApi) return;
        const item = media[kind];
        clearMediaDraft(item);
        if (item.url) item.draft = { file: null, url: "", crop: null };
        showPendingMedia();
        item.upload.focus({ preventScroll: true });
    }

    async function stageMedia(kind, trigger) {
        if (mediaPreparing || mediaLocked || !mediaApi) return;
        const item = media[kind];
        const current = item.draft || item;
        const editing = trigger === item.editCrop;
        const revision = mediaRevision;
        let failed = false;
        mediaPreparing = true;
        reportMedia("Loading preview…");
        syncMedia();
        try {
            const result = await window.omexiProfileCrop.open({
                kind, trigger, radius: current.crop?.radius,
                file: editing ? item.draft?.file : null,
                url: editing ? current.url : "",
                crop: editing ? current.crop : null
            });
            if (!result || mediaRevision !== revision) return;
            const { crop, file: draftFile } = result;
            const url = draftFile ? URL.createObjectURL(draftFile) : item.url;
            clearMediaDraft(item);
            const sameCrop = item.crop && Object.keys(crop).every((key) => {
                const saved = key === "radius" ? item.crop.radius ?? 50 : item.crop[key];
                return Math.abs(crop[key] - saved) < .000001;
            });
            item.draft = !draftFile && sameCrop ? null : { file: draftFile, url, crop };
        } catch (error) {
            failed = true;
            if (mediaRevision === revision) reportMedia(error.message, true);
        } finally {
            if (mediaRevision === revision) {
                mediaPreparing = false;
                if (!failed) showPendingMedia();
                else syncMedia();
                if (trigger?.isConnected) trigger.focus({ preventScroll: true });
            }
        }
    }

    async function saveMedia() {
        for (const [kind, item] of Object.entries(media)) {
            if (!item.draft) continue;
            reportMedia(`Saving ${kind}…`);
            try {
                if (item.draft.url) {
                    const result = item.draft.file
                        ? await mediaApi.uploadProfileImage(kind, item.draft.file, item.draft.crop)
                        : await mediaApi.updateProfileImageCrop(kind, item.draft.crop,
                            new URL(item.url, document.baseURI).searchParams.get("v"));
                    const saved = readMediaUrl(result.url, kind);
                    if (!saved) throw new Error("The server did not return the saved image.");
                    item.url = saved;
                    item.crop = result.crop ?? item.draft.crop ?? null;
                    item.type = result.type || item.draft.file?.type || item.type;
                } else {
                    await mediaApi.removeProfileImage(kind);
                    item.url = "";
                    item.crop = null;
                    item.type = "";
                }
                clearMediaDraft(item);
                syncMedia();
            } catch (error) {
                if (error?.status === 409) needsMediaRefresh = true;
                reportMedia(error?.message || `Could not save the ${kind}.`, true);
                return false;
            }
        }
        reportMedia("");
        return true;
    }

    function setMediaLocked(value) {
        mediaLocked = value;
        syncMedia();
    }

    function readMediaUrl(value, kind) {
        if (typeof value !== "string") return "";
        // These paths are issued by the local profile media route.
        return value.match(new RegExp(`^/api/me/profile-images/${kind}\\?v=[0-9a-f-]{36}$`)) ? value : "";
    }

    async function loadProfileImages() {
        const api = window.omexiApi;
        if (!api?.getProfileImages) return;
        mediaApi = null;
        syncMedia();
        try {
            const { images, crops, types } = await api.getProfileImages();
            for (const [kind, item] of Object.entries(media)) {
                item.url = readMediaUrl(images?.[kind], kind);
                item.crop = crops?.[kind] || null;
                item.type = types?.[kind] || "";
            }
            needsMediaRefresh = false;
        } catch (error) {
            if (error?.status !== 401) reportMedia("Could not load your saved profile images.", true);
        } finally {
            mediaApi = api;
            syncMedia();
        }
    }
    window.addEventListener("DOMContentLoaded", loadProfileImages);

    for (const [kind, item] of Object.entries(media)) {
        item.upload.addEventListener("click", () => void stageMedia(kind, item.upload));
        item.editCrop.addEventListener("click", () => void stageMedia(kind, item.editCrop));
        item.remove.addEventListener("click", () => removeMedia(kind));
    }

    function onOpen(trigger) {
        opener = trigger instanceof HTMLElement ? trigger : document.activeElement;
        content.scrollTop = 0;
        modal.querySelector('[data-user-settings-tab][aria-selected="true"]')?.focus();
        if (needsMediaRefresh) void loadProfileImages();
    }

    function onClose() {
        resetMediaDrafts();
        if (opener?.isConnected) opener.focus();
        opener = null;
    }

    modal.addEventListener("keydown", (event) => {
        if (event.key !== "Tab") return;
        const card = modal.querySelector(".user-settings-card");
        const focusable = Array.from(card.querySelectorAll("button, input, a[href]")).filter(
            (control) => !control.disabled && control.tabIndex >= 0 && control.getClientRects().length > 0
        );
        const first = focusable[0];
        const last = focusable.at(-1);
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
        }
    });

    window.omexiUserSettings = {
        bindPalettes, syncIdentity, syncPalette, onOpen, onClose, showCategory, setMediaLocked, saveMedia, getAvatar,
        cropBackground, applyAvatarRadius,
        isMediaPreparing: () => mediaPreparing
    };
})();
