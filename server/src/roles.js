const { all, get, withWriteTransaction } = require("./db");
const { requireAuth } = require("./auth");

const shared = ["read_messages", "send_messages", "reply", "attach_code", "ping", "edit_own", "delete_own", "invite"];
const moderationKeys = ["ban_members", "kick_members", "timeout_members", "warn_members", "view_mod_log"];
const keys = { groups: shared, servers: [...shared, "create_channels", "delete_channels", ...moderationKeys] };
const spaces = { groups: "group", servers: "server" };
const memberPageSize = 50;
const defaults = (scope, value) => Object.fromEntries(keys[scope].map((key) => [key, value]));
const roleIcons = new Set(["shield", "crown", "star", "bolt", "heart", "sparkles", "diamond", "flame", "leaf", "moon", "code", "music"]);
const defaultAppearance = { icon: null, color: null, endColor: null, angle: 90 };

// Everyone is implicit in membership. The two pairs of foreign keys on an
// assignment ensure its role and its member belong to the same group or server.
async function initRoles() {
    await withWriteTransaction(async (write, read) => {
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
        // NULL lets the member list skip unstyled roles, including all pre-existing ones.
        if (!await read("SELECT 1 FROM pragma_table_info('roles') WHERE name = 'appearance'")) {
            await write("ALTER TABLE roles ADD COLUMN appearance TEXT CHECK (appearance IS NULL OR json_valid(appearance))");
        }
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
            if (scope === "servers") {
                permissions.invite = permissions.create_channels = permissions.delete_channels = -1;
                for (const key of moderationKeys) permissions[key] = -1;
                // Upgrade the original Everyone template and fill in missing keys without changing any grants.
                const prior = await read("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'add_server_everyone'");
                if (prior && !prior.sql.includes("ban_members")) await write("DROP TRIGGER add_server_everyone");
                const initialModeration = value => JSON.stringify(Object.fromEntries(moderationKeys.map(key => [key, value])));
                await write(`UPDATE roles SET permissions = json_patch(
                    CASE WHEN priority = 0 THEN ? ELSE ? END, permissions)
                    WHERE server_id IS NOT NULL AND json_type(permissions, '$.ban_members') IS NULL`,
                    [initialModeration(-1), initialModeration(0)]);
            }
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

// Roster viewers get one badge and that role's explicit decisions. They do
// not need a member's other assignments or effective permissions.
function displayRoleSql(scope, spaceId, userId) {
    const column = spaces[scope] + "_id";
    return `(
        SELECT json_object('name', name, 'priority', priority, 'appearance', json(appearance),
            'permissions', json((
                SELECT json_group_object(key, value) FROM json_each(badge.permissions)
                WHERE type = 'integer' AND value IN (-1, 1)
            )))
        FROM (
            SELECT name, priority, appearance, permissions FROM roles WHERE ${column} = ${spaceId} AND priority = 0
            UNION ALL
            SELECT r.name, r.priority, r.appearance, r.permissions FROM role_members rm JOIN roles r ON r.id = rm.role_id
            WHERE rm.${column} = ${spaceId} AND rm.user_id = ${userId}
        ) badge
        WHERE appearance IS NOT NULL ORDER BY priority DESC LIMIT 1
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
    const timeout = scope === "servers" ? `(SELECT until FROM server_timeouts
        WHERE server_id = space.id AND user_id = ?2 AND until > unixepoch('subsec') * 1000)` : "NULL";
    return `
        SELECT '${scope}' AS scope, space.owner_user_id = ?2 AS is_owner,
            ${roleGrantsSql(scope, "space.id", "?2")} AS grants, ${timeout} AS timeout_until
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
    SELECT 'dm', 0, NULL, NULL FROM dm_participants
    WHERE channel_id = ?1 AND user_id = ?2 AND EXISTS (SELECT 1 FROM chat WHERE type = 'dm')
`;

async function permissionsForChannel(channelId, userId, read = get) {
    const row = await read(channelAccessSql, [channelId, userId]);
    if (!row) return {};
    if (row.scope === "dm") return defaults("groups", true);
    const permissions = effectivePermissions(row.scope, row.is_owner, row.grants);
    if (row.timeout_until && !row.is_owner) {
        permissions.send_messages = permissions.edit_own = false;
        permissions.timeout_until = row.timeout_until;
    }
    return permissions;
}

// Use this guard inside message writes so a concurrent role change cannot
// invalidate a permission check between SELECT and INSERT/UPDATE/DELETE.
function channelPermissionSql(required) {
    if (!required.every((key) => shared.includes(key))) throw new TypeError("Unknown chat permission");
    const checks = required.map((key) =>
        `EXISTS (SELECT 1 FROM json_each(access.grants) WHERE json_extract(value, '$.${key}') = 1)`
    );
    if (required.includes("send_messages") || required.includes("edit_own")) checks.push("access.timeout_until IS NULL");
    return `EXISTS (SELECT 1 FROM (${channelAccessSql}) access
        WHERE access.scope = 'dm' OR access.is_owner OR (${checks.join(" AND ") || "1"}))`;
}

const validId = (id) => typeof id === "string" && /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
const roleFields = (kind) => `
    id, name, priority, permissions, appearance,
    CASE WHEN priority = 0 THEN (SELECT COUNT(*) FROM ${kind}_members WHERE ${kind}_id = roles.${kind}_id)
        ELSE (SELECT COUNT(*) FROM role_members WHERE role_id = roles.id) END AS member_count
`;
const decode = (role) => ({
    ...role,
    permissions: JSON.parse(role.permissions),
    appearance: role.appearance ? JSON.parse(role.appearance) : defaultAppearance
});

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

function normalizeAppearance(value) {
    if (!validObject(value) || Object.keys(value).some((key) => !Object.hasOwn(defaultAppearance, key))) return null;
    const { icon, color, endColor, angle } = { ...defaultAppearance, ...value };
    const opaque = (hex) => typeof hex === "string" && /^#[a-f0-9]{6}$/i.test(hex);
    if (icon !== null && !roleIcons.has(icon)) return null;
    if (color !== null && !opaque(color)) return null;
    if (endColor !== null && (!color || !opaque(endColor))) return null;
    if (!Number.isInteger(angle) || angle < 0 || angle > 359) return null;
    return { icon, color: color && color.toUpperCase(), endColor: endColor && endColor.toUpperCase(), angle: endColor ? angle : 90 };
}

function prepareRole(scope, body, existing) {
    if (Object.keys(body).some((key) => !["name", "priority", "permissions", "appearance"].includes(key))) {
        return { status: 400, error: "Expected a role name, priority, permissions and appearance." };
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
    const appearance = normalizeAppearance(body.appearance === undefined ? existing?.appearance || defaultAppearance : body.appearance);
    if (!appearance) return { status: 400, error: "Use a template icon, opaque six-digit hex colours and an angle from 0 to 359." };
    return {
        id: existing?.id, name, priority, appearance,
        permissions: { ...defaults(scope, 0), ...existing?.permissions, ...permissions }
    };
}

// A single-role edit and a batch share the same validation and transaction.
// Resolve all priorities against the final state before the first write.
async function saveRoles({ kind, scope, id, method, roleId, body }, write, readAll) {
    const batch = method === "PATCH" && !roleId;
    if (batch && (!validObject(body) || Object.keys(body).length !== 1 ||
        !Array.isArray(body.roles) || !body.roles.length || body.roles.length > 256)) {
        return { status: 400, error: "Provide between 1 and 256 role changes." };
    }
    const current = await readAll(`
        SELECT id, name, priority, permissions, appearance FROM roles WHERE ${kind}_id = ?
    `, [id]);
    const byId = new Map(current.map((role) => [role.id, decode(role)]));
    const changed = new Set();
    const drafts = [];
    let refreshMembers = false;
    let permissionsChanged = false;
    for (const draft of batch ? body.roles : [body]) {
        if (!validObject(draft) || (!batch && Object.hasOwn(draft, "id"))) {
            return { status: 400, error: "Invalid role." };
        }
        const { id: key = roleId, ...fields } = draft;
        const existing = byId.get(key);
        if (key !== undefined) {
            if (!Number.isSafeInteger(key) || key <= 0 || changed.has(key)) return { status: 400, error: "Invalid or duplicate role ID." };
            if (!existing) return { status: 404, error: "Role not found." };
            changed.add(key);
        }
        const role = prepareRole(scope, fields, existing);
        if (role.error) return role;
        drafts.push(role);
        if (existing) {
            const changedPermissions = Object.keys(role.permissions).some((key) => role.permissions[key] !== existing.permissions[key]);
            const styled = Boolean(role.appearance.icon || role.appearance.color);
            permissionsChanged ||= changedPermissions;
            refreshMembers ||= Object.keys(defaultAppearance).some((k) => role.appearance[k] !== existing.appearance[k]) ||
                (styled && (changedPermissions || role.name !== existing.name || role.priority !== existing.priority));
        }
    }
    const priorities = new Set(current.filter((role) => !changed.has(role.id)).map((role) => role.priority));
    for (const role of drafts) {
        if (priorities.has(role.priority)) return { status: 409, error: "This priority is already in use." };
        priorities.add(role.priority);
    }

    // SQLite checks UNIQUE immediately. When one draft takes another's priority,
    // stage only the displaced assignments on this private connection. Reusing
    // their role IDs handles cycles even with all 256 slots occupied. Foreign
    // keys stay enabled and a failed write rolls back the entire transaction.
    const displaced = drafts.filter((role) => role.id && byId.get(role.id).priority !== role.priority &&
        priorities.has(byId.get(role.id).priority)).map((role) => role.id);
    if (displaced.length) {
        const ids = JSON.stringify(displaced);
        await write(`CREATE TEMP TABLE staged_assignments AS
            SELECT role_id, user_id FROM role_members WHERE role_id IN (SELECT value FROM json_each(?))`, [ids]);
        await write("DELETE FROM roles WHERE id IN (SELECT value FROM json_each(?))", [ids]);
    }
    for (const role of drafts) {
        const appearance = role.appearance.icon || role.appearance.color ? JSON.stringify(role.appearance) : null;
        const result = await write(`
            INSERT INTO roles (id, ${kind}_id, name, priority, permissions, appearance) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET name = excluded.name, priority = excluded.priority,
                permissions = excluded.permissions, appearance = excluded.appearance
        `, [role.id || null, id, role.name, role.priority, JSON.stringify(role.permissions), appearance]);
        role.id ??= result.lastID;
    }
    if (displaced.length) {
        await write(`INSERT INTO role_members (${kind}_id, role_id, user_id)
            SELECT ?, role_id, user_id FROM staged_assignments`, [id]);
    }
    const rows = await readAll(`
        SELECT ${roleFields(kind)} FROM roles WHERE id IN (SELECT value FROM json_each(?))
    `, [JSON.stringify(drafts.map((role) => role.id))]);
    const saved = new Map(rows.map((role) => [role.id, decode(role)]));
    const result = batch ? { roles: drafts.map((role) => saved.get(role.id)) } : { role: saved.get(drafts[0].id) };
    if (refreshMembers || permissionsChanged) result.notice = refreshMembers ? { refreshMembers: true } : {};
    return result;
}

async function updateRoles(context, write, read, readAll) {
    const { kind, id, method, roleId, memberId, body } = context;
    if (method === "POST" || method === "PATCH") return saveRoles(context, write, readAll);
    const role = await read(`SELECT priority, appearance FROM roles WHERE ${kind}_id = ? AND id = ?`, [id, roleId]);
    if (!role) return { status: 404, error: "Role not found." };
    if (role.priority === 0) return { status: 400, error: "Everyone is permanent and applies to all members." };
    if (method === "DELETE") {
        await write("DELETE FROM roles WHERE id = ?", [roleId]);
        return { ok: true, notice: role.appearance ? { refreshMembers: true } : {} };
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
    if (!role.appearance) return { ok: true, notice: { userId: memberId } };
    const row = await read(`SELECT ${displayRoleSql(context.scope, "?1", "?2")} AS badge`, [id, memberId]);
    return { ok: true, notice: { refreshMembers: true, memberId, display_role: JSON.parse(row.badge) } };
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
                const operation = async (write, read, readAll) => {
                    const space = await read(`
                        SELECT s.owner_user_id FROM ${scope} s JOIN ${kind}_members m ON m.${kind}_id = s.id
                        WHERE s.id = ? AND m.user_id = ?
                    `, [id, userId]);
                    if (!space) return { status: 404, error: "Membership not found." };
                    if (space.owner_user_id !== userId) return { status: 403, error: "Only the owner can manage roles." };
                    return write ? updateRoles(context, write, read, readAll) : listRoles(context);
                };
                const mutation = req.method !== "GET" && req.method !== "HEAD";
                const { notice, ...result } = await (mutation ? withWriteTransaction(operation) : operation(null, get));
                if (result.error) return res.status(result.status).json({ error: result.error });
                if (notice) await notifyRolesChanged?.({ scope, id, ...notice });
                return res.set("Cache-Control", "private, no-store").status(req.method === "POST" ? 201 : 200).json(result);
            } catch (error) {
                return next(error);
            }
        };
        app.get(path, requireAuth, handle);
        app.post(path, requireAuth, handle);
        app.patch(path, requireAuth, handle);
        app.patch(path + "/:roleId", requireAuth, handle);
        app.delete(path + "/:roleId", requireAuth, handle);
        app.put(path + "/:roleId/members/:userId", requireAuth, handle);
    }
}

module.exports = {
    initRoles, roleGrantsSql, displayRoleSql, effectivePermissions, permissionsFor, permissionsForChannel,
    channelPermissionSql, mountRoleRoutes
};
