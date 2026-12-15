const { randomInt } = require("node:crypto");

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const shortInvitePattern = /^[A-Za-z0-9]{8}$/;
const legacyGroupPattern = /^[a-fA-F0-9]{8}$/;

// Both callers allocate under BEGIN IMMEDIATE. Keep the old eight-hex-digit
// namespace reserved so existing group invites can still be entered in any case.
async function allocateInviteCode(read) {
    for (;;) {
        const code = Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join("");
        if (legacyGroupPattern.test(code)) continue;
        const taken = await read(`
            SELECT 1 FROM groups WHERE invite_code = ?1
            UNION ALL SELECT 1 FROM server_channel_invites WHERE code = ?1 LIMIT 1
        `, [code]);
        if (!taken) return code;
    }
}

function normalizeGroupInvite(code) {
    return legacyGroupPattern.test(code) ? code.toLowerCase() : code;
}

module.exports = { allocateInviteCode, shortInvitePattern, normalizeGroupInvite };
