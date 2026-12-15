(() => {
    "use strict";

    let source = "";
    let sourceType = "";
    let stillUrl = "";
    const peerObservers = new WeakMap();
    const peerFrames = new Map();
    const peerAvatarUrl = /^\/api\/channels\/[1-9]\d*\/avatars\/[1-9]\d*\?v=[0-9a-f-]{36}$/;
    const profileMediaPath = /^\/api\/users\/[1-9]\d*\/profile-images\/(avatar|banner)$/;
    const profilePaints = new WeakMap();

    function paintFrame(canvas, image, width, height, crop, maxSize, kind) {
        const side = Math.min(width, height);
        const isBanner = kind === "banner";
        const sourceX = crop ? width * crop.x : isBanner ? 0 : (width - side) / 2;
        const sourceY = crop ? height * crop.y : isBanner ? 0 : (height - side) / 2;
        const sourceWidth = crop ? width * crop.w : isBanner ? width : side;
        const sourceHeight = crop ? height * crop.h : isBanner ? height : side;
        if (isBanner) {
            const scale = Math.min(1, maxSize / Math.max(sourceWidth, sourceHeight));
            canvas.width = Math.max(1, Math.round(sourceWidth * scale));
            canvas.height = Math.max(1, Math.round(sourceHeight * scale));
        } else {
            canvas.width = canvas.height = Math.max(1, Math.round(Math.min(maxSize, sourceWidth, sourceHeight)));
        }
        canvas.getContext("2d").drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
    }

    async function stillFrame(url, crop, maxSize = 192, kind = "avatar") {
        const response = await fetch(url);
        if (!response.ok) throw new Error("Avatar unavailable");
        const bytes = await response.blob();
        const canvas = document.createElement("canvas");
        let decoded = false;
        if (typeof ImageDecoder === "function") {
            let decoder;
            try {
                decoder = new ImageDecoder({ type: "image/gif", data: await bytes.arrayBuffer(), preferAnimation: true });
                const { image } = await decoder.decode({ frameIndex: 0 });
                try {
                    paintFrame(canvas, image, image.displayWidth, image.displayHeight, crop, maxSize, kind);
                    decoded = true;
                } finally {
                    image.close();
                }
            } catch {
                // Let the browser's image element decode the first available frame.
            } finally {
                decoder?.close();
            }
        }
        if (!decoded) {
            const objectUrl = URL.createObjectURL(bytes);
            try {
                const image = new Image();
                await new Promise((resolve, reject) => {
                    image.onload = resolve;
                    image.onerror = reject;
                    image.src = objectUrl;
                });
                paintFrame(canvas, image, image.naturalWidth, image.naturalHeight, crop, maxSize, kind);
            } finally {
                URL.revokeObjectURL(objectUrl);
            }
        }
        return new Promise((resolve, reject) => {
            canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Could not create avatar frame")));
        });
    }

    async function sync({ url = "", type = "", crop = null } = {}) {
        if (url === source && type === sourceType) return;
        source = url;
        sourceType = type;
        if (stillUrl) URL.revokeObjectURL(stillUrl);
        stillUrl = "";
        document.body.style.removeProperty("--chat-avatar-frame");
        delete document.body.dataset.chatAvatar;
        if (!url) return;

        document.body.dataset.chatAvatar = type === "image/gif" ? "gif" : "still";
        if (type !== "image/gif") return;
        try {
            const frame = await stillFrame(url, crop);
            if (url !== source || type !== sourceType) return;
            stillUrl = URL.createObjectURL(frame);
            document.body.style.setProperty("--chat-avatar-frame", `url("${stillUrl}")`);
        } catch {
            // Keep the avatar placeholder until a usable still frame is available.
        }
    }

    function getPeerAvatar(avatar) {
        return typeof avatar?.url === "string" && peerAvatarUrl.test(avatar.url) ? avatar : null;
    }

    function peerStillFrame(media, kind = "avatar") {
        let frame = peerFrames.get(media.url);
        if (frame) peerFrames.delete(media.url);
        else frame = stillFrame(media.url, media.crop, kind === "banner" ? 320 : 128, kind)
            .then((blob) => URL.createObjectURL(blob)).catch(() => "");
        peerFrames.set(media.url, frame);
        if (peerFrames.size > 128) {
            const oldest = peerFrames.keys().next().value;
            const expired = peerFrames.get(oldest);
            peerFrames.delete(oldest);
            void expired.then((url) => { if (url) URL.revokeObjectURL(url); });
        }
        return frame;
    }

    function showPeerAvatar(element, avatar) {
        if (!avatar) return;
        const { cropBackground, applyAvatarRadius } = window.omexiUserSettings;
        const { size, position } = cropBackground(avatar.crop);
        applyAvatarRadius(element, "peer", avatar.crop?.radius);
        element.style.setProperty("--peer-avatar-image", `url("${avatar.url}")`);
        element.style.setProperty("--peer-avatar-size", size);
        element.style.setProperty("--peer-avatar-position", position);
        element.dataset.peerAvatarType = avatar.type === "image/gif" ? "gif" : "still";
        if (element.dataset.peerAvatarType === "gif") {
            void peerStillFrame(avatar).then((url) => {
                if (url && element.isConnected) element.style.setProperty("--peer-avatar-frame", `url("${url}")`);
            });
        }
    }

    function renderPeers(thread, avatars) {
        peerObservers.get(thread)?.disconnect();
        peerObservers.delete(thread);
        const elements = thread.querySelectorAll("[data-peer-avatar]");
        if (!elements.length) return;
        const observer = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                observer.unobserve(entry.target);
                if (entry.target.isConnected) showPeerAvatar(entry.target, avatars[Number(entry.target.dataset.peerAvatar)]);
            }
        }, { root: thread, rootMargin: "160px" });
        peerObservers.set(thread, observer);
        elements.forEach((element) => observer.observe(element));
    }

    function getProfileMediaUrl(media, kind) {
        if (typeof media?.url !== "string") return "";
        let url;
        try {
            url = new URL(media.url, window.location.origin);
        } catch {
            return "";
        }
        const kindMatch = url.pathname.match(profileMediaPath);
        const revision = url.searchParams.get("v") || "";
        const channel = url.searchParams.get("channel");
        if (url.origin !== window.location.origin || kindMatch?.[1] !== kind ||
            !/^[0-9a-f-]{36}$/.test(revision) || (channel && !/^[1-9]\d*$/.test(channel))) return "";
        return `${url.pathname}?v=${revision}${channel ? `&channel=${channel}` : ""}`;
    }

    function paintProfileMedia(element, media, kind, { still = false } = {}) {
        if (!element) return false;
        const url = getProfileMediaUrl(media, kind);
        const useFrame = media?.type === "image/gif" && (still || matchMedia("(prefers-reduced-motion: reduce)").matches);
        const previous = profilePaints.get(element);
        if (previous?.url === url && previous.useFrame === useFrame) return Boolean(url);
        // Leaving an active or hovered DM can require decoding the first frame.
        // Keep its current image visible until that frame is ready.
        if (previous?.url !== url) {
            element.style.removeProperty("--profile-media-image");
            delete element.dataset.profileMedia;
        }
        if (!url) {
            profilePaints.delete(element);
            return false;
        }
        const paint = { url, useFrame };
        profilePaints.set(element, paint);
        const { cropBackground, applyAvatarRadius } = window.omexiUserSettings;
        const show = (image, crop) => {
            if (profilePaints.get(element) !== paint) return;
            const { size, position } = cropBackground(crop);
            if (kind === "avatar") applyAvatarRadius(element, "peer", media.crop?.radius);
            element.style.setProperty("--profile-media-image", `url("${image}")`);
            element.style.setProperty("--profile-media-position", position);
            element.style.setProperty("--profile-media-size", size);
            element.dataset.profileMedia = kind;
        };
        if (useFrame) void peerStillFrame({ ...media, url }, kind).then((frame) => {
            if (frame) show(frame, null);
            else if (profilePaints.get(element) === paint) paintProfileMedia(element, null, kind);
        });
        else show(url, media.crop);
        return true;
    }

    window.omexiChatAvatar = Object.freeze({ getPeerAvatar, renderPeers });
    window.omexiProfileMedia = Object.freeze({ paint: paintProfileMedia });
    window.addEventListener("profile-avatar-change", (event) => void sync(event.detail));
    window.addEventListener("DOMContentLoaded", () => void sync(window.omexiUserSettings?.getAvatar?.()));
})();
