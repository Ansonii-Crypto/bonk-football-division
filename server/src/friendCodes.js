const { randomInt } = require("node:crypto");
const rateLimit = require("express-rate-limit");
const { requireAuth } = require("./auth");
const { all, get, run, withWriteTransaction } = require("./db");

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const generateCode = () => Array.from({ length: 12 }, () => alphabet[randomInt(alphabet.length)]).join("");
const validCode = (value) => typeof value === "string" && /^[A-Za-z0-9]{12}$/.test(value);
const perAccount = (limit) => rateLimit({
    windowMs: 60_000,
    limit,
    keyGenerator: (req) => String(req.user.id),
    message: { error: "Please wait a minute and try again." },
    standardHeaders: true,
    legacyHeaders: false
});

// Search people this account already encounters. An exact ID can still be
// blocked without disclosing the profile of an otherwise unrelated user.
const knownPeople = `
    WITH contacts(id) AS (
        SELECT user_two_id FROM friends WHERE user_one_id = ?1
        UNION SELECT user_one_id FROM friends WHERE user_two_id = ?1
        UNION SELECT recipient_user_id FROM friend_requests WHERE requester_user_id = ?1
        UNION SELECT requester_user_id FROM friend_requests WHERE recipient_user_id = ?1
        UNION SELECT peer.user_id FROM dm_participants viewer JOIN dm_participants peer USING (channel_id)
            WHERE viewer.user_id = ?1
        UNION SELECT peer.user_id FROM group_members viewer JOIN group_members peer USING (group_id)
            WHERE viewer.user_id = ?1
        UNION SELECT peer.user_id FROM server_members viewer JOIN server_members peer USING (server_id)
            WHERE viewer.user_id = ?1
    ), people AS (
        SELECT u.id, COALESCE(NULLIF(u.public_username, ''), u.username) AS username,
               u.discriminator, u.display_name
        FROM contacts JOIN users u ON u.id = contacts.id WHERE u.id != ?1
    )
`;

const mountFriendCodeRoutes = (app, { broadcastFriendChanges, broadcastToUser }) => {
    const path = "/api/me/friend-code";
    app.use(path, (_req, res, next) => {
        res.set("Cache-Control", "private, no-store");
        next();
    });
    const notify = (userId) => broadcastToUser(userId, { type: "friend_code_changed" });

    app.get(path, requireAuth, async (req, res) => {
        const { id } = req.user;
        const [current, blocked] = await Promise.all([
            get("SELECT code FROM friend_codes WHERE user_id = ?", [id]),
            all(`${knownPeople}
                SELECT b.blocked_id AS id, p.username, p.discriminator, p.display_name
                FROM friend_code_blocks b LEFT JOIN people p ON p.id = b.blocked_id
                WHERE b.owner_id = ?1 ORDER BY p.username COLLATE NOCASE, b.blocked_id`, [id])
        ]);
        res.json({ code: current?.code || null, blocked });
    });

    // Compare with the displayed code so a stale tab cannot invalidate a newer one.
    app.post(path, requireAuth, perAccount(12), async (req, res) => {
        const code = generateCode();
        const previous = req.body?.previous;
        if (previous != null && !validCode(previous)) return res.status(400).json({ error: "Invalid previous code." });
        const { changes } = previous == null
            ? await run("INSERT INTO friend_codes (user_id, code) VALUES (?, ?) ON CONFLICT(user_id) DO NOTHING", [req.user.id, code])
            : await run("UPDATE friend_codes SET code = ? WHERE user_id = ? AND code = ?", [code, req.user.id, previous]);
        if (!changes) return res.status(409).json({ error: "Your code changed on another device." });
        notify(req.user.id);
        res.json({ code });
    });

    app.delete(path, requireAuth, async (req, res) => {
        if (!validCode(req.body?.previous)) return res.status(400).json({ error: "Missing or invalid previous code." });
        const { changes } = await run("DELETE FROM friend_codes WHERE user_id = ? AND code = ?",
            [req.user.id, req.body.previous]);
        if (!changes) return res.status(409).json({ error: "Your code changed on another device." });
        notify(req.user.id);
        res.json({ code: null });
    });

    app.get(path + "/people", requireAuth, perAccount(120), async (req, res) => {
        const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
        if (!query || query.length > 64) return res.json({ people: [] });
        const people = await all(`${knownPeople}
            SELECT * FROM people p
            WHERE (instr(lower(p.username || '#' || p.discriminator), lower(?2)) > 0
                OR instr(lower(p.display_name), lower(?2)) > 0 OR CAST(p.id AS TEXT) = ?2)
              AND NOT EXISTS (SELECT 1 FROM friend_code_blocks WHERE owner_id = ?1 AND blocked_id = p.id)
            ORDER BY CAST(p.id AS TEXT) = ?2 DESC, p.username COLLATE NOCASE, p.id LIMIT 8`,
            [req.user.id, query]);
        res.json({ people });
    });

    const updateBlock = async (req, res) => {
        const id = Number(req.params.id);
        if (!/^[1-9]\d*$/.test(req.params.id) || !Number.isSafeInteger(id) || id === req.user.id) {
            return res.status(400).json({ error: "Enter someone else’s numeric user ID." });
        }
        const { changes } = req.method === "PUT"
            ? await run(`
                INSERT INTO friend_code_blocks (owner_id, blocked_id)
                SELECT ?, id FROM users WHERE id = ? ON CONFLICT DO NOTHING`, [req.user.id, id])
            : await run("DELETE FROM friend_code_blocks WHERE owner_id = ? AND blocked_id = ?", [req.user.id, id]);
        if (!changes && req.method === "PUT" && !await get("SELECT 1 FROM users WHERE id = ?", [id])) {
            return res.status(404).json({ error: "No account has that user ID." });
        }
        if (changes) notify(req.user.id);
        res.json({ ok: true });
    };
    app.put(path + "/blocked/:id", requireAuth, perAccount(30), updateBlock);
    app.delete(path + "/blocked/:id", requireAuth, updateBlock);

    app.post("/api/friends/code", requireAuth, perAccount(20), async (req, res) => {
        const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
        if (!validCode(code)) {
            return res.status(400).json({ error: "Enter the 12-character friend code exactly as shared." });
        }
        const { id } = req.user;
        // Validation, accepting any outstanding request and becoming friends
        // must happen atomically relative to revocation, blocking and retries.
        const result = await withWriteTransaction(async (write, read) => {
            const user = await read(`
                SELECT u.id, COALESCE(NULLIF(u.public_username, ''), u.username) AS username, u.discriminator
                FROM friend_codes c JOIN users u ON u.id = c.user_id
                WHERE c.code = ? AND NOT EXISTS (
                    SELECT 1 FROM friend_code_blocks WHERE owner_id = c.user_id AND blocked_id = ?
                )`, [code, id]);
            if (!user || user.id === id) return { user };
            const pair = [Math.min(id, user.id), Math.max(id, user.id)];
            const friendship = await write(`
                INSERT INTO friends (user_one_id, user_two_id, created_at) VALUES (?, ?, ?)
                ON CONFLICT(user_one_id, user_two_id) DO NOTHING`, [...pair, Date.now()]);
            const requests = await write(`
                DELETE FROM friend_requests WHERE (requester_user_id = ? AND recipient_user_id = ?)
                    OR (requester_user_id = ? AND recipient_user_id = ?)`, [id, user.id, user.id, id]);
            return { user, added: Boolean(friendship.changes), cleared: Boolean(requests.changes) };
        });
        if (!result.user) return res.status(404).json({ error: "That friend code is unavailable." });
        if (result.user.id === id) return res.status(400).json({ error: "You can’t use your own friend code." });
        if (result.added || result.cleared) broadcastFriendChanges(id, result.user.id);
        res.status(result.added ? 201 : 200).json({ friend: result.user, added: result.added });
    });
};

module.exports = { mountFriendCodeRoutes };
