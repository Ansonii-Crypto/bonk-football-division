const { all, get, withWriteTransaction } = require("./db");
const { requireAuth } = require("./auth");
const { permissionsFor } = require("./roles");
const ruleFormat = require("../../frontend/js/rule-format");
const ruleLayout = require("../../frontend/js/rule-layout");

const actions = {
    warn: "warn_members",
    timeout: "timeout_members",
    clear_timeout: "timeout_members",
    kick: "kick_members",
    ban: "ban_members",
    unban: "ban_members"
};
const pageSize = 40;
const validId = (value) => Number.isSafeInteger(value) && value > 0;
const isText = (value, limit) => typeof value === "string" && value.length <= limit &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
const missing = { status: 404, error: "Server not found." };
const forbidden = { status: 403, error: "You don’t have permission to do that in this server." };

async function initModeration() {
    await withWriteTransaction(async (write, read) => {
        await write(`
            CREATE TABLE IF NOT EXISTS server_rules (
                server_id INTEGER PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
                rules TEXT NOT NULL,
                blocks_json TEXT CHECK (blocks_json IS NULL OR json_valid(blocks_json))
            )
        `);
        // Keep historical text untouched until the owner publishes a layout.
        if (!await read("SELECT 1 FROM pragma_table_info('server_rules') WHERE name = 'blocks_json'")) {
            await write("ALTER TABLE server_rules ADD COLUMN blocks_json TEXT CHECK (blocks_json IS NULL OR json_valid(blocks_json))");
        }
        // Snapshot handles and priority so a later rename or role edit cannot rewrite the event.
        await write(`
            CREATE TABLE IF NOT EXISTS server_moderation_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
                action TEXT NOT NULL,
                actor_id INTEGER NOT NULL,
                actor_name TEXT NOT NULL,
                actor_priority INTEGER NOT NULL,
                user_id INTEGER,
                username TEXT,
                reason TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                until INTEGER,
                acknowledged_at INTEGER
            )
        `);
        await write("CREATE INDEX IF NOT EXISTS idx_server_actions ON server_moderation_log(server_id, id)");
        await write(`CREATE INDEX IF NOT EXISTS idx_pending_warnings ON server_moderation_log(server_id, user_id, id)
            WHERE action = 'warn' AND acknowledged_at IS NULL`);
        // Restrictions outlive membership. Leaving and rejoining must not reset a timeout.
        await write(`
            CREATE TABLE IF NOT EXISTS server_timeouts (
                server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                log_id INTEGER NOT NULL REFERENCES server_moderation_log(id) ON DELETE CASCADE,
                until INTEGER NOT NULL,
                PRIMARY KEY (server_id, user_id)
            )
        `);
        await write(`
            CREATE TABLE IF NOT EXISTS server_bans (
                server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                log_id INTEGER NOT NULL REFERENCES server_moderation_log(id) ON DELETE CASCADE,
                PRIMARY KEY (server_id, user_id)
            )
        `);
        await write("CREATE INDEX IF NOT EXISTS idx_server_bans ON server_bans(server_id, log_id)");
    });
}

// The owner's rank is above the highest assignable role. Everyone has priority 0.
function prioritySql(server, user) {
    return `COALESCE((SELECT MAX(r.priority) FROM role_members rm JOIN roles r ON r.id = rm.role_id
        WHERE rm.server_id = ${server} AND rm.user_id = ${user}), 0)`;
}

async function memberInfo(read, serverId, userId) {
    return read(`
        SELECT u.id, COALESCE(NULLIF(u.public_username, ''), u.username) || '#' || u.discriminator AS username,
            s.owner_user_id = u.id AS is_owner,
            CASE WHEN s.owner_user_id = u.id THEN 256 ELSE ${prioritySql("s.id", "u.id")} END AS priority
        FROM server_members m JOIN servers s ON s.id = m.server_id JOIN users u ON u.id = m.user_id
        WHERE m.server_id = ? AND m.user_id = ?
    `, [serverId, userId]);
}

// Only the original moderator, the owner or a higher-ranked moderator can undo a sanction.
const issuerFields = `history.actor_id, history.actor_priority,
    ${prioritySql("history.server_id", "history.actor_id")} AS current_priority`;
function canReverse(actor, sanction) {
    return Boolean(actor.is_owner || actor.id === sanction.actor_id ||
        actor.priority > Math.max(sanction.actor_priority, sanction.current_priority));
}

async function readServerChatIds(read, serverId) {
    const row = await read(`
        SELECT json_group_array(channels.id) AS ids
        FROM channels
        JOIN server_channels ON server_channels.id = channels.server_channel_id
        WHERE server_channels.server_id = ?;
    `, [serverId]);
    return JSON.parse(row.ids);
}

function publishedRules(row) {
    const result = { rules: row?.rules ?? "" };
    if (row?.blocks_json != null) result.blocks = JSON.parse(row.blocks_json);
    return result;
}

async function summary({ serverId, actor, permissions }) {
    const [rules, timeout, warnings] = await Promise.all([
        get("SELECT rules, blocks_json FROM server_rules WHERE server_id = ?", [serverId]),
        get(`SELECT t.until, history.reason FROM server_timeouts t
             JOIN server_moderation_log history ON history.id = t.log_id
             WHERE t.server_id = ? AND t.user_id = ? AND t.until > ?`, [serverId, actor.id, Date.now()]),
        all(`SELECT id, reason, created_at FROM server_moderation_log
             WHERE server_id = ? AND user_id = ? AND action = 'warn' AND acknowledged_at IS NULL
             ORDER BY id LIMIT ?`, [serverId, actor.id, pageSize])
    ]);
    return {
        ...publishedRules(rules), priority: actor.priority, permissions, is_owner: Boolean(actor.is_owner),
        timeout_until: timeout?.until ?? null, timeout_reason: timeout?.reason || "", server_time: Date.now(), warnings
    };
}

async function listActions({ serverId, actor, permissions, query }, bans) {
    if (!(bans ? permissions.ban_members : permissions.view_mod_log)) return forbidden;
    const { before } = query;
    if (before !== undefined && (typeof before !== "string" || !/^[1-9]\d*$/.test(before) || !validId(Number(before)))) {
        return { status: 400, error: "Invalid page cursor." };
    }
    const rows = await all(`
        SELECT history.id, history.action, history.user_id, history.username, history.actor_name,
            history.reason, history.created_at, history.until ${bans ? ", " + issuerFields : ""}
        FROM ${bans ? "server_bans b JOIN server_moderation_log history ON history.id = b.log_id" : "server_moderation_log history"}
        WHERE ${bans ? "b.server_id" : "history.server_id"} = ?
            AND ${bans ? "b.log_id" : "history.id"} < ?
        ORDER BY ${bans ? "b.log_id" : "history.id"} DESC LIMIT ?
    `, [serverId, Number(before ?? Number.MAX_SAFE_INTEGER), pageSize + 1]);
    const entries = rows.slice(0, pageSize).map(({ actor_id, actor_priority, current_priority, ...entry }) => {
        if (bans) entry.can_unban = canReverse(actor, { actor_id, actor_priority, current_priority });
        return entry;
    });
    return { entries, next_cursor: rows.length > pageSize ? entries.at(-1).id : null };
}

function record({ write, serverId, actor }, action, target, reason = "", until = null) {
    return write(`
        INSERT INTO server_moderation_log
            (server_id, action, actor_id, actor_name, actor_priority, user_id, username, reason, created_at, until)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [serverId, action, actor.id, actor.username, actor.priority, target?.id ?? null, target?.username ?? null,
        reason, Date.now(), until]);
}

async function saveRules(context) {
    const { actor, serverId, body, write } = context;
    if (!actor.is_owner) return forbidden;
    let result;
    if (body && Object.hasOwn(body, "blocks")) {
        if (Object.hasOwn(body, "rules")) return { status: 400, error: "Send either rule boxes or plain rules." };
        const { blocks, rules, issue } = ruleLayout.validate(body.blocks);
        if (issue) return { status: 400, error: issue };
        result = { blocks, rules };
    } else {
        if (!isText(body?.rules, ruleFormat.maxLength)) return { status: 400, error: "Invalid or oversized server rules." };
        const rules = body.rules.replace(/\r\n?/g, "\n").trim();
        const { issue } = ruleFormat.parse(rules);
        if (issue) return { status: 400, error: issue };
        result = { rules };
    }
    await write(`INSERT INTO server_rules(server_id, rules, blocks_json) VALUES (?, ?, ?)
        ON CONFLICT(server_id) DO UPDATE SET rules = excluded.rules, blocks_json = excluded.blocks_json`,
        [serverId, result.rules, result.blocks ? JSON.stringify(result.blocks) : null]);
    await record(context, "rules");
    return { ...result, notice: { serverId, action: "rules" } };
}

async function acknowledge({ write, serverId, actor, body }) {
    if (!validId(body?.id)) return { status: 400, error: "Choose a warning." };
    const result = await write(`UPDATE server_moderation_log SET acknowledged_at = ?
        WHERE id = ? AND server_id = ? AND user_id = ? AND action = 'warn' AND acknowledged_at IS NULL`,
        [Date.now(), body.id, serverId, actor.id]);
    return result.changes ? { ok: true, notice: { action: "ack", serverId, userId: actor.id } }
        : { status: 404, error: "Warning not found." };
}

async function moderate(context) {
    const { actor, permissions, serverId, body, write, read } = context;
    const { action, user_id: userId, reason = "", duration_minutes: minutes } = body || {};
    if (typeof action !== "string" || !Object.hasOwn(actions, action) || !validId(userId)) {
        return { status: 400, error: "Choose an action and member." };
    }
    if (!permissions[actions[action]] || userId === actor.id) return forbidden;
    if (!isText(reason, 500) || (action === "warn" && !reason.trim())) {
        return { status: 400, error: "Use up to 500 characters. A warning needs a reason." };
    }
    if (action === "timeout" && (!Number.isInteger(minutes) || minutes < 1 || minutes > 40320)) {
        return { status: 400, error: "Choose a timeout between 1 minute and 28 days." };
    }
    const unban = action === "unban";
    const target = unban
        ? await read(`SELECT b.user_id AS id, history.username, ${issuerFields}
            FROM server_bans b JOIN server_moderation_log history ON history.id = b.log_id
            WHERE b.server_id = ? AND b.user_id = ?`, [serverId, userId])
        : await memberInfo(read, serverId, userId);
    if (!target) return { status: 404, error: unban ? "Ban not found." : "Member not found." };
    if (unban ? !canReverse(actor, target) : actor.priority <= target.priority) return forbidden;
    if (action === "timeout" || action === "clear_timeout") {
        const current = await read(`SELECT ${issuerFields}
            FROM server_timeouts t JOIN server_moderation_log history ON history.id = t.log_id
            WHERE t.server_id = ? AND t.user_id = ? AND t.until > ?`, [serverId, userId, Date.now()]);
        if (current && !canReverse(actor, current)) return forbidden;
        if (!current && action === "clear_timeout") return { status: 404, error: "No active timeout." };
    }

    // All checks, the immutable history entry and the resulting changes share the same write lock.
    const until = action === "timeout" ? Date.now() + minutes * 60000 : null;
    const { lastID: logId } = await record(context, action, target, reason.trim(), until);
    const result = { ok: true, notice: { serverId, action, userId } };
    if (action === "timeout") {
        await write(`INSERT INTO server_timeouts(server_id, user_id, log_id, until) VALUES (?, ?, ?, ?)
            ON CONFLICT(server_id, user_id) DO UPDATE SET log_id = excluded.log_id, until = excluded.until`,
            [serverId, userId, logId, until]);
    } else if (action === "clear_timeout") {
        await write("DELETE FROM server_timeouts WHERE server_id = ? AND user_id = ?", [serverId, userId]);
    } else if (action === "kick" || action === "ban") {
        if (action === "ban") {
            await write("INSERT INTO server_bans(server_id, user_id, log_id) VALUES (?, ?, ?)", [serverId, userId, logId]);
        }
        const channelIds = await readServerChatIds(read, serverId);
        await write("DELETE FROM server_members WHERE server_id = ? AND user_id = ?", [serverId, userId]);
        result.removal = { serverId, channelIds, userIds: [userId], action };
    } else if (unban) {
        await write("DELETE FROM server_bans WHERE server_id = ? AND user_id = ?", [serverId, userId]);
    }
    return result;
}

function mountModerationRoutes(app, { notifyServerRemoval, notifyModerationChange }) {
    const path = "/api/servers/:id/moderation";
    const route = handler => async (req, res, next) => {
        try {
            res.set("Cache-Control", "private, no-store");
            const serverId = Number(req.params.id);
            if (!validId(serverId) || String(serverId) !== req.params.id) return res.status(404).json({ error: missing.error });
            const operation = async (write, read) => {
                const actor = await memberInfo(read, serverId, req.user.id);
                if (!actor) return missing;
                const permissions = await permissionsFor("servers", serverId, actor.id, read);
                if (!Object.keys(permissions).length) return missing;
                return handler({ serverId, actor, permissions, write, read, body: req.body, query: req.query });
            };
            const mutation = req.method !== "GET" && req.method !== "HEAD";
            const { removal, notice, ...result } = await (mutation ? withWriteTransaction(operation) : operation(null, get));
            if (result.error) return res.status(result.status).json({ error: result.error });
            if (removal) notifyServerRemoval?.(removal);
            if (notice) await notifyModerationChange?.(notice);
            return res.json(result);
        } catch (error) {
            return next(error);
        }
    };
    app.get(path, requireAuth, route(summary));
    app.patch(path, requireAuth, route(saveRules));
    app.post(path + "/ack", requireAuth, route(acknowledge));
    app.post(path + "/actions", requireAuth, route(moderate));
    app.get(path + "/log", requireAuth, route(context => listActions(context, false)));
    app.get(path + "/bans", requireAuth, route(context => listActions(context, true)));
}

module.exports = { initModeration, mountModerationRoutes, prioritySql, issuerFields, canReverse, readServerChatIds, publishedRules };
