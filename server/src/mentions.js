const { all } = require("./db");
const { requireAuth } = require("./auth");

// Include offline and paginated members. Restrict both search results and
// rendered identities to people who participate in this conversation.
const channelPeople = `
    WITH participants(id) AS (
        SELECT user_id FROM dm_participants WHERE channel_id = ?1
        UNION ALL
        SELECT gm.user_id FROM channels c
        JOIN group_members gm ON gm.group_id = c.group_id
        WHERE c.id = ?1 AND c.type = 'group'
        UNION ALL
        SELECT sm.user_id FROM channels c
        JOIN server_channels sc ON sc.id = c.server_channel_id
        JOIN server_members sm ON sm.server_id = sc.server_id
        WHERE c.id = ?1 AND c.type = 'server'
    ), people AS (
        SELECT u.id, COALESCE(NULLIF(u.public_username, ''), u.username) AS username,
            u.discriminator, u.display_name
        FROM participants p JOIN users u ON u.id = p.id
    )
`;

function mountMentionRoutes(app, isChannelMember) {
    app.get("/api/channels/:id/mentions", requireAuth, async (req, res) => {
        const channelId = Number(req.params.id);
        const query = req.query.q ?? "";
        if (!Number.isSafeInteger(channelId) || channelId < 1 || typeof query !== "string" || query.length > 64) {
            return res.status(400).json({ error: "Invalid channel or search term." });
        }
        if (!await isChannelMember(req.user.id, channelId)) return res.status(403).json({ error: "Forbidden" });
        const people = await all(`${channelPeople}
            SELECT * FROM people
            WHERE instr(lower(username || '#' || discriminator), lower(?2)) > 0
               OR instr(lower(display_name), lower(?2)) > 0 OR CAST(id AS TEXT) = ?2
            ORDER BY CAST(id AS TEXT) = ?2 DESC, id = ?3,
                instr(lower(username), lower(?2)) = 1 DESC, username COLLATE NOCASE, id
            LIMIT 8`, [channelId, query.trim(), req.user.id]);
        res.set("Cache-Control", "private, no-store").json({ people });
    });
}

async function resolveMentions(channelId, messages) {
    // One lookup for a history page, none for pages with no mention syntax.
    // Keep the source text intact for editing and copying. The formatter
    // decides which tokens are literal code and which actually ping.
    const requested = new Map();
    const ids = new Set();
    for (const message of messages) {
        if (!message.body?.includes("@")) continue;
        for (const [, value] of message.body.matchAll(/<!?@([1-9][0-9]{0,15})>/g)) {
            const id = Number(value);
            if (!Number.isSafeInteger(id)) continue;
            if (!requested.has(message)) requested.set(message, new Set());
            requested.get(message).add(id);
            ids.add(id);
        }
    }
    if (!ids.size) return;
    const people = await all(channelPeople + "SELECT * FROM people WHERE id IN (SELECT value FROM json_each(?2))",
        [channelId, JSON.stringify([...ids])]);
    const byId = new Map(people.map((person) => [person.id, person]));
    for (const [message, targets] of requested) {
        message.mentions = [...targets].map((id) => byId.get(id)).filter(Boolean);
    }
}

module.exports = { mountMentionRoutes, resolveMentions };
