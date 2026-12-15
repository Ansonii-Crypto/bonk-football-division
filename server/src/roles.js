const { all, get, withWriteTransaction } = require("./db");
const { requireAuth } = require("./auth");

const shared = ["read_messages", "send_messages", "reply", "attach_code", "ping", "edit_own", "delete_own", "invite"];
const keys = { groups: shared, servers: [...shared, "create_channels", "delete_channels"] };
const spaces = { groups: "group", servers: "server" };
const memberPageSize = 50;
const defaults = (scope, value) => Object.fromEntries(keys[scope].map((key) => [key, value]));

// Everyone is implicit in membership. The two pairs of foreign keys on an
// assignment ensure its role and its member belong to the same group or server.
async function initRoles() {
    await withWriteTransaction(async (write) => {
        await write(`
            CREATE TABLE IF NOT EXISTS roles (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                group_id INTEGER REFERENCES groups(id) ON DELETE CASCADE,
                server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,
                name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
                priority INTEGER NOT NULL CHECK (typeof(priority) = 'integer' AND priority BETWEEN 0 AND 255),
                permissions TEXT NOT NULL CHECK (json_valid(permissions)),
                CHECK ((group_id IS NULL) != (server_id IS NULL)),
                CHECK ((priority = 0) = (name = 'Everyone' COLLATE NOCASE)),
                UNIQUE(group_id, priority), UNIQUE(server_id, priority),
                UNIQUE(group_id, id), UNIQUE(server_id, id)
            )
        `);
        await write(`
            CREATE TABLE IF NOT EXISTS role_members (
                group_id INTEGER,
                server_id INTEGER,
                role_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL,
                CHECK ((group_id IS NULL) != (server_id IS NULL)),
                PRIMARY KEY (role_id, user_id),
                FOREIGN KEY (group_id, role_id) REFERENCES roles(group_id, id) ON DELETE CASCADE,
                FOREIGN KEY (server_id, role_id) REFERENCES roles(server_id, id) ON DELETE CASCADE,
                FOREIGN KEY (group_id, user_id) REFERENCES group_members(group_id, user_id) ON DELETE CASCADE,
                FOREIGN KEY (server_id, user_id) REFERENCES server_members(server_id, user_id) ON DELETE CASCADE
            )
        `);
        for (const [scope, kind] of Object.entries(spaces)) {
            const permissions = defaults(scope, 1);
            if (scope === "servers") permissions.invite = permissions.create_channels = permissions.delete_channels = -1;
            const initial = JSON.stringify(permissions);
            await write(`CREATE INDEX IF NOT EXISTS idx_role_members_${kind} ON role_members(${kind}_id, user_id, role_id)`);
            await write(`
                CREATE TRIGGER IF NOT EXISTS add_${kind}_everyone AFTER INSERT ON ${scope}
                BEGIN
                    INSERT INTO roles (${kind}_id, priority, name, permissions)
                    VALUES (NEW.id, 0, 'Everyone', '${initial}');
                END
            `);
            await write(`
                INSERT INTO roles (${kind}_id, priority, name, permissions)
                SELECT id, 0, 'Everyone', ? FROM ${scope}
                WHERE NOT EXISTS (SELECT 1 FROM roles WHERE ${kind}_id = ${scope}.id AND priority = 0)
            `, [initial]);
        }
    });
}

// Embed the same lookup in listings and in individual access checks. All SQL
// expressions here are supplied by the caller, never by a request.
function roleGrantsSql(scope, spaceId, userId) {
    const column = spaces[scope] + "_id";
    return `(
        SELECT json_group_array(json(permissions)) FROM (
            SELECT permissions, priority FROM roles WHERE ${column} = ${spaceId} AND priority = 0
            UNION ALL
            SELECT r.permissions, r.priority FROM role_members rm JOIN roles r ON r.id = rm.role_id
            WHERE rm.${column} = ${spaceId} AND rm.user_id = ${userId}
            ORDER BY priority
        )
    )`;
}

function effectivePermissions(scope, isOwner, grants) {
    if (isOwner) return defaults(scope, true);
    const result = defaults(scope, false);
    // A deny withholds a grant from that role. A grant from any priority,
    // including Everyone, survives. A neutral role follows the shared baseline.
    for (const role of JSON.parse(grants)) {
        for (const key of keys[scope]) if (role[key] === 1) result[key] = true;
    }
    return result;
}

function memberAccessSql(scope, spaceId) {
    const kind = spaces[scope];
    return `
        SELECT '${scope}' AS scope, space.owner_user_id = ?2 AS is_owner,
            ${roleGrantsSql(scope, "space.id", "?2")} AS grants
        FROM ${scope} space JOIN ${kind}_members m ON m.${kind}_id = space.id
        WHERE space.id = ${spaceId} AND m.user_id = ?2
    `;
}

async function permissionsFor(scope, id, userId, read = get) {
    if (!Object.hasOwn(spaces, scope)) return {};
    const row = await read(memberAccessSql(scope, "?1"), [id, userId]);
    return row ? effectivePermissions(scope, row.is_owner, row.grants) : {};
}

const channelAccessSql = `
    WITH chat AS (
        SELECT c.type, c.group_id, sc.server_id
        FROM channels c LEFT JOIN server_channels sc ON sc.id = c.server_channel_id
        WHERE c.id = ?1
    )
    ${memberAccessSql("groups", "(SELECT group_id FROM chat WHERE type = 'group')")}
    UNION ALL
    ${memberAccessSql("servers", "(SELECT server_id FROM chat WHERE type = 'server')")}
    UNION ALL
    SELECT 'dm', 0, NULL FROM dm_participants
    WHERE channel_id = ?1 AND user_id = ?2 AND EXISTS (SELECT 1 FROM chat WHERE type = 'dm')
`;

async function permissionsForChannel(channelId, userId, read = get) {
    const row = await read(channelAccessSql, [channelId, userId]);
    if (!row) return {};
    return row.scope === "dm" ? defaults("groups", true) : effectivePermissions(row.scope, row.is_owner, row.grants);
}

// Use this guard inside message writes so a concurrent role change cannot
// invalidate a permission check between SELECT and INSERT/UPDATE/DELETE.
function channelPermissionSql(required) {
    if (!required.every((key) => shared.includes(key))) throw new TypeError("Unknown chat permission");
    const checks = required.map((key) =>
        `EXISTS (SELECT 1 FROM json_each(access.grants) WHERE json_extract(value, '$.${key}') = 1)`
    );
    return `EXISTS (SELECT 1 FROM (${channelAccessSql}) access
        WHERE access.scope = 'dm' OR access.is_owner OR (${checks.join(" AND ") || "1"}))`;
}

const validId = (id) => typeof id === "string" && /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
const roleFields = (kind) => `
    id, name, priority, permissions,
    CASE WHEN priority = 0 THEN (SELECT COUNT(*) FROM ${kind}_members WHERE ${kind}_id = roles.${kind}_id)
        ELSE (SELECT COUNT(*) FROM role_members WHERE role_id = roles.id) END AS member_count
`;
const decode = (role) => ({ ...role, permissions: JSON.parse(role.permissions) });

async function listRoles({ kind, id, query, userId }) {
    const { q = "", after, role_id: filter } = query;
    if (typeof q !== "string" || q.length > 80 || (after !== undefined && after !== "0" && !validId(after)) ||
        (filter !== undefined && !validId(filter))) return { status: 400, error: "Invalid member search." };
    const roles = (await all(`
        SELECT ${roleFields(kind)} FROM roles WHERE ${kind}_id = ? ORDER BY priority DESC
    `, [id])).map(decode);
    const role = roles.find((entry) => entry.id === Number(filter));
    if (filter && !role) return { status: 404, error: "Role not found." };
    const rows = await all(`
        WITH roster AS (
            SELECT u.id, COALESCE(NULLIF(u.public_username, ''), u.username) AS username,
                u.display_name, u.discriminator
            FROM ${kind}_members m JOIN users u ON u.id = m.user_id
            WHERE m.${kind}_id = ?1 AND m.user_id > ?2
        )
        SELECT roster.*, (
            SELECT json_group_array(role_id) FROM role_members WHERE ${kind}_id = ?1 AND user_id = roster.id
        ) AS role_ids FROM roster
        WHERE (?3 = '' OR instr(lower(username || '#' || discriminator), lower(?3)) > 0
            OR instr(lower(display_name), lower(?3)) > 0 OR CAST(id AS TEXT) = ?3)
            AND (?4 IS NULL OR EXISTS (SELECT 1 FROM role_members WHERE role_id = ?4 AND user_id = roster.id))
        ORDER BY id LIMIT ?5
    `, [id, Number(after || 0), q.trim(), role?.priority ? role.id : null, memberPageSize + 1]);
    const members = rows.slice(0, memberPageSize).map((row) => ({ ...row, role_ids: JSON.parse(row.role_ids) }));
    return { roles, members, owner_id: userId, next_cursor: rows.length > memberPageSize ? members.at(-1).id : null };
}

function validObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function saveRole({ scope, kind, id, body }, existing, write, read) {
    if (!validObject(body) || Object.keys(body).some((key) => !["name", "priority", "permissions"].includes(key))) {
        return { status: 400, error: "Expected a role name, priority and permissions." };
    }
    const { name: rawName = existing?.name, priority = existing?.priority, permissions = {} } = body;
    const name = typeof rawName === "string" ? rawName.trim() : "";
    const everyone = existing?.priority === 0;
    if (everyone && (name !== "Everyone" || priority !== 0)) {
        return { status: 400, error: "Everyone keeps its name and priority 0." };
    }
    if (!name || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name) || (!everyone && /^everyone$/i.test(name))) {
        return { status: 400, error: "Choose a name up to 40 characters. Everyone is reserved." };
    }
    if (!Number.isInteger(priority) || priority < (everyone ? 0 : 1) || priority > 255) {
        return { status: 400, error: "Choose a whole priority from 1 to 255." };
    }
    if (!validObject(permissions) || Object.entries(permissions).some(([key, value]) =>
        !keys[scope].includes(key) || ![-1, 0, 1].includes(value))) {
        return { status: 400, error: "Check the permission names and use only −1, 0 or 1." };
    }
    if (await read(`SELECT 1 FROM roles WHERE ${kind}_id = ? AND priority = ? AND id != ?`,
        [id, priority, existing?.id || 0])) return { status: 409, error: "This priority is already in use." };
    const settings = JSON.stringify({ ...defaults(scope, 0), ...existing?.permissions, ...permissions });
    let roleId = existing?.id;
    if (existing) {
        await write("UPDATE roles SET name = ?, priority = ?, permissions = ? WHERE id = ?", [name, priority, settings, roleId]);
    } else {
        const result = await write(`INSERT INTO roles (name, priority, permissions, ${kind}_id) VALUES (?, ?, ?, ?)`,
            [name, priority, settings, id]);
        roleId = result.lastID;
    }
    return { role: decode(await read(`SELECT ${roleFields(kind)} FROM roles WHERE id = ?`, [roleId])) };
}

async function updateRoles(context, write, read) {
    const { kind, id, method, roleId, memberId, body } = context;
    if (method === "POST") return saveRole(context, null, write, read);
    const role = await read(`SELECT id, name, priority, permissions FROM roles WHERE ${kind}_id = ? AND id = ?`, [id, roleId]);
    if (!role) return { status: 404, error: "Role not found." };
    if (method === "PATCH") return saveRole(context, decode(role), write, read);
    if (role.priority === 0) return { status: 400, error: "Everyone is permanent and applies to all members." };
    if (method === "DELETE") {
        await write("DELETE FROM roles WHERE id = ?", [roleId]);
        return { ok: true };
    }
    if (typeof body?.assigned !== "boolean") return { status: 400, error: "Choose whether to assign this role." };
    if (!await read(`SELECT 1 FROM ${kind}_members WHERE ${kind}_id = ? AND user_id = ?`, [id, memberId])) {
        return { status: 404, error: "Member not found." };
    }
    if (body.assigned) {
        await write(`INSERT INTO role_members (${kind}_id, role_id, user_id) VALUES (?, ?, ?)
            ON CONFLICT(role_id, user_id) DO NOTHING`, [id, roleId, memberId]);
    } else {
        await write("DELETE FROM role_members WHERE role_id = ? AND user_id = ?", [roleId, memberId]);
    }
    return { ok: true };
}

function mountRoleRoutes(app, notifyRolesChanged) {
    for (const [scope, kind] of Object.entries(spaces)) {
        const path = `/api/${scope}/:id/roles`;
        const handle = async (req, res, next) => {
            try {
                if (!Object.values(req.params).every(validId)) return res.status(404).json({ error: "Invalid ID." });
                const id = Number(req.params.id);
                const userId = req.user.id;
                const memberId = req.params.userId && Number(req.params.userId);
                const context = { id, scope, kind, userId, memberId, roleId: req.params.roleId && Number(req.params.roleId),
                    method: req.method, body: req.body, query: req.query };
                const operation = async (write, read) => {
                    const space = await read(`
                        SELECT s.owner_user_id FROM ${scope} s JOIN ${kind}_members m ON m.${kind}_id = s.id
                        WHERE s.id = ? AND m.user_id = ?
                    `, [id, userId]);
                    if (!space) return { status: 404, error: "Membership not found." };
                    if (space.owner_user_id !== userId) return { status: 403, error: "Only the owner can manage roles." };
                    return write ? updateRoles(context, write, read) : listRoles(context);
                };
                const mutation = req.method !== "GET" && req.method !== "HEAD";
                const result = await (mutation ? withWriteTransaction(operation) : operation(null, get));
                if (result.error) return res.status(result.status).json({ error: result.error });
                // Creating an unassigned role or renaming one cannot change access.
                if (memberId || req.method === "DELETE" || (req.method === "PATCH" && req.body.permissions)) {
                    await notifyRolesChanged?.({ scope, id, ...(memberId && { userId: memberId }) });
                }
                return res.set("Cache-Control", "private, no-store").status(req.method === "POST" ? 201 : 200).json(result);
            } catch (error) {
                return next(error);
            }
        };
        app.get(path, requireAuth, handle);
        app.post(path, requireAuth, handle);
        app.patch(path + "/:roleId", requireAuth, handle);
        app.delete(path + "/:roleId", requireAuth, handle);
        app.put(path + "/:roleId/members/:userId", requireAuth, handle);
    }
}

module.exports = {
    initRoles, roleGrantsSql, effectivePermissions, permissionsFor, permissionsForChannel,
    channelPermissionSql, mountRoleRoutes
};
