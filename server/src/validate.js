const usernamePattern = /^(?=.{3,20}$)(?=.*[A-Za-z0-9])[A-Za-z0-9][A-Za-z0-9_.-]*[A-Za-z0-9_]$/;
const messageSurfacePatterns = new Set(["none", "glass", "pattern1", "pattern2", "pattern3", "pattern4"]);

const normalizeUsername = (value = "") => value.trim().toLowerCase();
const normalizeEmail = (value = "") => value.trim().toLowerCase();
const normalizeDiscriminator = (value = "") => String(value).trim();
const normalizeMessageSurfacePattern = (value = "") => {
    const normalized = String(value || "")
        .trim()
        .toLowerCase();
    if (normalized === "pattern-01" || normalized === "pattern01" || normalized === "svg1" || normalized === "surface1") {
        return "pattern1";
    }
    if (normalized === "pattern-02" || normalized === "pattern02" || normalized === "svg2" || normalized === "surface2") {
        return "pattern2";
    }
    if (normalized === "pattern-03" || normalized === "pattern03" || normalized === "svg3" || normalized === "surface3") {
        return "pattern3";
    }
    if (normalized === "pattern-04" || normalized === "pattern04" || normalized === "svg4" || normalized === "surface4") {
        return "pattern4";
    }
    return normalized;
};
const normalizeMessageSurfaceColor = (value = "") => {
    const raw = String(value || "").trim();
    const prefixed = raw.startsWith("#") ? raw : `#${raw}`;
    return prefixed.toUpperCase();
};

const isValidUsername = (value) => usernamePattern.test(value);
const isValidDiscriminator = (value) => /^\d{4}$/.test(value);
const isValidMessageSurfacePattern = (value) => messageSurfacePatterns.has(normalizeMessageSurfacePattern(value));
const isValidMessageSurfaceColor = (value) => /^#[0-9A-F]{6}$/i.test(normalizeMessageSurfaceColor(value));
const isValidEmailNode = (value) => {
    if (!value) {
        return false;
    }
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
};

const validatePassword = (value) => typeof value === "string" && value.length >= 8;

const profileImageSignatures = {
    "image/png": (bytes) => bytes.length >= 33 && bytes.subarray(0, 16).equals(
        Buffer.from("89504e470d0a1a0a0000000d49484452", "hex")
    ),
    "image/jpeg": (bytes) => bytes.length >= 16 && bytes.subarray(0, 3).equals(
        Buffer.from("ffd8ff", "hex")
    ),
    "image/gif": (bytes) => bytes.length >= 24 && /^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6)),
    "image/webp": (bytes) => bytes.length >= 20 && bytes.toString("ascii", 0, 4) === "RIFF" &&
        bytes.readUInt32LE(4) + 8 === bytes.length && bytes.toString("ascii", 8, 12) === "WEBP"
};

const profileImageTypes = Object.keys(profileImageSignatures);
const isValidProfileImage = (contentType, bytes) =>
    Buffer.isBuffer(bytes) && Object.hasOwn(profileImageSignatures, contentType) && profileImageSignatures[contentType](bytes);

const maxImageBytes = 4 * 1024 * 1024;
function readInlineImage(value) {
    const match = typeof value === "string" && /^data:(image\/(?:png|jpeg|webp|gif));base64,/.exec(value);
    if (!match || value.length - match[0].length > Math.ceil(maxImageBytes / 3) * 4) return null;
    const encoded = value.slice(match[0].length);
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.length > maxImageBytes || !isValidProfileImage(match[1], bytes) || bytes.toString("base64") !== encoded) return null;
    return { bytes, type: match[1] };
}

const groupBackgroundPatterns = new Set(["solid", "gradient", "grid", "dots", "stripes"]);
const groupBackgroundDefaultAngles = { gradient: 145, stripes: 45 };
const validateGroupChatBackground = (value) => {
    if (value === null) return null;
    if (!value || typeof value !== "object" || !groupBackgroundPatterns.has(value.pattern)) return undefined;
    const { pattern, base, accent } = value;
    if (typeof base !== "string" || !isValidMessageSurfaceColor(base) ||
        typeof accent !== "string" || !isValidMessageSurfaceColor(accent)) return undefined;
    const background = { pattern, base: base.toUpperCase(), accent: accent.toUpperCase() };
    if (Object.hasOwn(groupBackgroundDefaultAngles, pattern)) {
        const angle = value.angle === undefined ? groupBackgroundDefaultAngles[pattern] : value.angle;
        if (!Number.isInteger(angle) || angle < 0 || angle >= 360) return undefined;
        background.angle = angle;
    }
    return background;
};

const readGroupChatBackground = (value) => {
    if (!value) return null;
    try { return validateGroupChatBackground(JSON.parse(value)) ?? null; }
    catch { return null; }
};

const peerProfileSurfaceNames = new Set(["full_profile", "compact_profile", "member_row", "dm_profile"]);
const profileSurfaceNames = new Set([...peerProfileSurfaceNames, "nameplate", "notes_profile", "mention_highlight"]);

const validateProfileSurfaces = (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const surfaces = {};
    for (const [key, setting] of Object.entries(value)) {
        if (!profileSurfaceNames.has(key)) return undefined;
        const background = validateGroupChatBackground(setting);
        if (background === undefined) return undefined;
        surfaces[key] = background && {
            ...background,
            base: normalizeMessageSurfaceColor(background.base),
            accent: normalizeMessageSurfaceColor(background.accent)
        };
    }
    return surfaces;
};

const readProfileSurfaces = (value, { peer = false } = {}) => {
    try {
        const surfaces = validateProfileSurfaces(JSON.parse(value)) || {};
        return Object.fromEntries(Object.entries(surfaces).filter(([key, background]) =>
            background && (!peer || peerProfileSurfaceNames.has(key))));
    } catch {
        return {};
    }
};

module.exports = {
    normalizeUsername,
    normalizeEmail,
    normalizeDiscriminator,
    normalizeMessageSurfacePattern,
    normalizeMessageSurfaceColor,
    isValidUsername,
    isValidDiscriminator,
    isValidMessageSurfacePattern,
    isValidMessageSurfaceColor,
    isValidEmailNode,
    validatePassword,
    profileImageTypes,
    isValidProfileImage,
    maxImageBytes,
    readInlineImage,
    validateGroupChatBackground,
    readGroupChatBackground,
    validateProfileSurfaces,
    readProfileSurfaces,
    usernamePattern,
    messageSurfacePatterns
};
