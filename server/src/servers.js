const { allocateInviteCode, shortInvitePattern } = require("./inviteCodes");
const { all, get, run, withWriteTransaction, migrateServerChatChannels } = require("./db");
const { requireAuth } = require("./auth");
const { roleGrantsSql, displayRoleSql, effectivePermissions, permissionsFor } = require("./roles");
const { initModeration, prioritySql, issuerFields, canReverse, readServerChatIds, publishedRules } = require("./moderation");
const { readInlineImage, readProfileSurfaces, validateGroupChatBackground } = require("./validate");

const defaultChannelName = "general";
const membersPageSize = 40;
const legacyInvitePattern = /^[A-Fa-f0-9]{32}$/;
const statNames = ["members", "online", "channels", "messages", "created_at"];

function channelName(raw) {
    const name = typeof raw === "string" ? raw.trim().toLowerCase().replace(/\s+/g, "-") : "";
    return name.length <= 48 && /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(name) ? name : null;
}

function overviewSettings(input) {
    const visible = input?.visible;
    if (!Array.isArray(visible) || visible.length > statNames.length ||
        visible.some((name) => !statNames.includes(name)) || new Set(visible).size !== visible.length) return null;
    const background = validateGroupChatBackground(input.background);
    return background === undefined ? null : { visible, background };
}

const initServers = async () => {
    await run(`
        CREATE TABLE IF NOT EXISTS servers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            invite_code TEXT NOT NULL UNIQUE,
            created_at INTEGER NOT NULL,
            icon BLOB,
            creation_key TEXT,
            overview_settings TEXT
        );
    `);
    await run(`
        CREATE TABLE IF NOT EXISTS server_members (
            server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            joined_at INTEGER NOT NULL,
            PRIMARY KEY (server_id, user_id)
        );
    `);
    await run("CREATE INDEX IF NOT EXISTS idx_server_members_user_id ON server_members(user_id, server_id);");
    await run("CREATE INDEX IF NOT EXISTS idx_servers_owner_user_id ON servers(owner_user_id);");
    const columns = await all("PRAGMA table_info(servers)");
    if (!columns.some((column) => column.name === "icon")) await run("ALTER TABLE servers ADD COLUMN icon BLOB");
    if (!columns.some((column) => column.name === "creation_key")) await run("ALTER TABLE servers ADD COLUMN creation_key TEXT");
    if (!columns.some((column) => column.name === "overview_settings")) await run("ALTER TABLE servers ADD COLUMN overview_settings TEXT");
    await run("CREATE UNIQUE INDEX IF NOT EXISTS idx_servers_creation_key ON servers(owner_user_id, creation_key);");
    // Only servers predating the channels table need a default channel.
    // An owner may deliberately leave a modern server empty across restarts.
    await withWriteTransaction(async (write, read) => {
        if (await read("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'server_channels'")) return;
        await write(`
            CREATE TABLE server_channels (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                UNIQUE(server_id, name)
            );
        `);
        await write(`
            INSERT INTO server_channels (server_id, name, created_at)
            SELECT id, ?, created_at FROM servers
        `, [defaultChannelName]);
    });
    await run(`
        CREATE TABLE IF NOT EXISTS server_channel_invites (
            server_channel_id INTEGER PRIMARY KEY REFERENCES server_channels(id) ON DELETE CASCADE,
            code TEXT NOT NULL UNIQUE COLLATE BINARY
                CHECK (length(code) = 8 AND code NOT GLOB '*[^A-Za-z0-9]*')
        );
    `);
    // Creating a server and adding its owner must succeed or fail together.
    await run(`
        CREATE TRIGGER IF NOT EXISTS add_server_owner_to_members
        AFTER INSERT ON servers
        BEGIN
            INSERT INTO server_members (server_id, user_id, joined_at)
            VALUES (NEW.id, NEW.owner_user_id, NEW.created_at);
        END;
    `);
    await migrateServerChatChannels();
    await run(`
        INSERT INTO channels (type, created_at, server_channel_id)
        SELECT 'server', created_at, id FROM server_channels
        WHERE NOT EXISTS (SELECT 1 FROM channels WHERE server_channel_id = server_channels.id)
    `);
    await initModeration();
};

const serverFields = `
    servers.id, servers.name, servers.owner_user_id, servers.invite_code,
    servers.icon IS NOT NULL AS has_icon,
    channel.id AS server_channel_id, channel.name AS channel_name, chat.id AS channel_id
`;
const firstChannel = `
    LEFT JOIN server_channels AS channel ON channel.id = (
        SELECT id FROM server_channels WHERE server_id = servers.id ORDER BY id LIMIT 1
    )
    LEFT JOIN channels AS chat ON chat.server_channel_id = channel.id
`;

function saveChannelInvite(write, channelId, code) {
    return write("INSERT INTO server_channel_invites (server_channel_id, code) VALUES (?, ?)", [channelId, code]);
}

async function createTextChannel(write, read, serverId, name, createdAt, code) {
    const { lastID: id } = await write("INSERT INTO server_channels (server_id, name, created_at) VALUES (?, ?, ?)",
        [serverId, name, createdAt]);
    const { lastID: channel_id } = await write("INSERT INTO channels (type, created_at, server_channel_id) VALUES ('server', ?, ?)",
        [createdAt, id]);
    await saveChannelInvite(write, id, code || await allocateInviteCode(read));
    return { id, name, channel_id };
}

// The owner-facing compatibility invite follows the first text channel.
// Its legacy NOT NULL UNIQUE column needs a non-redeemable value when empty.
async function syncFirstInvite(write, read, serverId) {
    const first = await read(`
        SELECT channel.id, invite.code FROM server_channels channel
        LEFT JOIN server_channel_invites invite ON invite.server_channel_id = channel.id
        WHERE channel.server_id = ? ORDER BY channel.id LIMIT 1
    `, [serverId]);
    let code = first?.code;
    if (first && !code) {
        code = await allocateInviteCode(read);
        await saveChannelInvite(write, first.id, code);
    }
    await write("UPDATE servers SET invite_code = ? WHERE id = ?", [code || "empty:" + serverId, serverId]);
}

function findInvitedChannel(read, code) {
    if (shortInvitePattern.test(code)) {
        return read(`
            SELECT channel.server_id, channel.id, channel.name, chat.id AS channel_id
            FROM server_channel_invites AS invite
            JOIN server_channels AS channel ON channel.id = invite.server_channel_id
            JOIN channels AS chat ON chat.server_channel_id = channel.id
            WHERE invite.code = ?;
        `, [code]);
    }
    return read(`
        SELECT servers.id AS server_id, channel.id, channel.name, chat.id AS channel_id
        FROM servers ${firstChannel}
        WHERE servers.invite_code = ? AND chat.id IS NOT NULL;
    `, [code.toLowerCase()]);
}

function toServer(row, userId) {
    const isOwner = row.owner_user_id === userId;
    const permissions = effectivePermissions("servers", isOwner, row.grants);
    return {
        id: row.id,
        name: row.name,
        icon_url: row.has_icon ? "/api/servers/" + row.id + "/icon" : "",
        channel: row.server_channel_id ? { id: row.server_channel_id, name: row.channel_name, channel_id: row.channel_id } : null,
        is_owner: isOwner,
        permissions,
        ...(permissions.invite && row.server_channel_id && { invite_code: row.invite_code })
    };
}

function readIcon(value) {
    if (value == null || value === "") return null;
    const image = readInlineImage(value);
    if (!image || !["image/png", "image/gif"].includes(image.type)) return undefined;
    const { bytes, type } = image;
    const width = type === "image/png" ? bytes.readUInt32BE(16) : bytes.readUInt16LE(6);
    const height = type === "image/png" ? bytes.readUInt32BE(20) : bytes.readUInt16LE(8);
    return width > 0 && width <= 256 && height === width ? bytes : undefined;
}

function readServerMembership(read, serverId, userId) {
    return read(`
        SELECT servers.owner_user_id, server_members.user_id AS member_id
        FROM servers
        LEFT JOIN server_members ON server_members.server_id = servers.id AND server_members.user_id = ?
        WHERE servers.id = ?;
    `, [userId, serverId]);
}

function serverUpdate(serverId, userId, permission, operation) {
    return withWriteTransaction(async (write, read) => {
        const member = await readServerMembership(read, serverId, userId);
        if (!member?.member_id) return { status: 404, error: "Server not found." };
        if (member.owner_user_id !== userId &&
            (!permission || !(await permissionsFor("servers", serverId, userId, read))[permission])) {
            return { status: 403, error: "You don't have permission to make this change." };
        }
        return operation(write, read);
    });
}

async function serverOverview(read, serverId, userId, onlineUserIds) {
    // Count the viewer's friends and posts independently. Joining either to the
    // entire roster would multiply rows, and each hover can use this one snapshot.
    const row = await read(`
        WITH online_users(user_id) AS (
            SELECT value FROM json_each(?3) UNION ALL SELECT ?2
        ), friends_of_viewer(user_id) AS (
            SELECT user_two_id FROM friends WHERE user_one_id = ?2
            UNION ALL SELECT user_one_id FROM friends WHERE user_two_id = ?2
        ), friend_counts AS (
            SELECT COUNT(*) AS personal_members,
                   COUNT(*) FILTER (WHERE f.user_id IN online_users) AS personal_online
            FROM friends_of_viewer f
            WHERE EXISTS (SELECT 1 FROM server_members sm WHERE sm.server_id = ?1 AND sm.user_id = f.user_id)
        ), server_chats AS MATERIALIZED (
            SELECT c.id FROM server_channels sc JOIN channels c ON c.server_channel_id = sc.id
            WHERE sc.server_id = ?1
        ), viewer_posts AS (
            SELECT COUNT(*) AS personal_messages, COUNT(DISTINCT channel_id) AS personal_channels
            FROM messages WHERE user_id = ?2 AND channel_id IN server_chats
        )
        SELECT servers.owner_user_id, servers.created_at, servers.overview_settings,
            viewer.joined_at AS personal_created_at,
            friend_counts.personal_members, friend_counts.personal_online,
            viewer_posts.personal_messages, viewer_posts.personal_channels,
            (SELECT COUNT(*) FROM server_members WHERE server_id = ?1) AS members,
            (SELECT COUNT(*) FROM server_members WHERE server_id = ?1
                AND user_id IN online_users) AS online,
            (SELECT COUNT(*) FROM server_chats) AS channels,
            (SELECT COUNT(*) FROM messages WHERE channel_id IN server_chats) AS messages
        FROM servers JOIN server_members viewer ON viewer.server_id = servers.id
        CROSS JOIN friend_counts CROSS JOIN viewer_posts
        WHERE servers.id = ?1 AND viewer.user_id = ?2
    `, [serverId, userId, JSON.stringify(onlineUserIds())]);
    if (!row) return null;
    const settings = overviewSettings(JSON.parse(row.overview_settings)) || { visible: statNames, background: null };
    // The owner needs all counters to preview changes before saving.
    const fields = row.owner_user_id === userId ? statNames : settings.visible;
    return {
        settings,
        stats: Object.fromEntries(fields.map(field => [field, row[field]])),
        personal: Object.fromEntries(fields.map(field => [field, row["personal_" + field]]))
    };
}

const memberSorts = {
    joined_desc: ["joined_at", "DESC"],
    joined_asc: ["joined_at", "ASC"],
    messages_desc: ["message_count", "DESC"],
    messages_asc: ["message_count", "ASC"]
};

const memberUsername = "COALESCE(NULLIF(users.public_username, ''), users.username)";
function memberNameFilter(search, parameter) {
    if (!search) return "";
    if (/^\d+$/.test(search)) return `AND server_members.user_id = ${parameter}`;
    return `AND (instr(lower(${memberUsername} || '#' || users.discriminator), lower(${parameter})) > 0
             OR instr(lower(users.display_name), lower(${parameter})) > 0)`;
}

const nonnegativeInteger = value => typeof value === "string" && /^\d+$/.test(value) && Number.isSafeInteger(Number(value));

// Only used by the moderation directory. Page IDs first so the regular roster
// doesn't load private role assignments or calculate anyone's activity.
async function filteredMembers(serverId, search, query) {
    const { sort = "joined_desc", after = "0" } = query;
    if (typeof sort !== "string" || !Object.hasOwn(memberSorts, sort)) return { status: 400, error: "Invalid member order." };
    const [column, direction] = memberSorts[sort];
    const [order, value, user] = typeof after === "string" ? after.split(":") : [];
    if (after !== "0" && (order !== sort || !nonnegativeInteger(value) || !nonnegativeInteger(user) ||
        Number(user) === 0 || after !== `${order}:${value}:${user}`)) return { status: 400, error: "Invalid member cursor." };
    const keys = ["role_id", "joined_from", "joined_before", "min_messages", "max_messages"];
    if (keys.some(key => query[key] !== undefined && !nonnegativeInteger(query[key]))) {
        return { status: 400, error: "Member filters must be whole, non-negative numbers." };
    }
    const [roleId, from, before, min, max] = keys.map(key => query[key] === undefined ? null : Number(query[key]));
    if (before !== null && before <= (from ?? 0)) return { status: 400, error: "Check the join date range." };
    if (max !== null && max < (min ?? 0)) return { status: 400, error: "Check the message count range." };
    const roles = await all("SELECT id, name, priority FROM roles WHERE server_id = ? ORDER BY priority DESC", [serverId]);
    const role = roles.find(item => item.id === roleId);
    if (roleId && !role) return { status: 404, error: "Role not found." };
    // Everyone is implicit. A zero filter selects members with no additional roles.
    const roleFilter = roleId === 0 || role?.priority
        ? `AND ${roleId === 0 ? "NOT" : ""} EXISTS (
            SELECT 1 FROM role_members rm WHERE rm.server_id = ?1 AND rm.user_id = server_members.user_id
                AND (?3 = 0 OR rm.role_id = ?3))` : "";
    // A join-date page only needs counts for its own rows. Filtering or sorting
    // on activity needs one server-wide tally, including members with no posts.
    const tally = column === "message_count" || min > 0 || max !== null;
    const rows = await all(`
        WITH chats AS MATERIALIZED (
            SELECT c.id FROM server_channels sc JOIN channels c ON c.server_channel_id = sc.id
            WHERE sc.server_id = ?1
        ), activity AS (
            -- Avoid scanning every server and private chat in user_id order for GROUP BY.
            SELECT user_id, COUNT(*) AS posts FROM messages INDEXED BY idx_messages_channel_id
            WHERE channel_id IN chats GROUP BY user_id
        ), matches AS MATERIALIZED (
            SELECT server_members.user_id, server_members.joined_at
                ${tally ? ", COALESCE(activity.posts, 0) AS message_count" : ""}
            FROM server_members
            ${search ? "JOIN users ON users.id = server_members.user_id" : ""}
            ${tally ? "LEFT JOIN activity ON activity.user_id = server_members.user_id" : ""}
            WHERE server_members.server_id = ?1
              AND (?4 IS NULL OR server_members.joined_at >= ?4)
              AND (?5 IS NULL OR server_members.joined_at < ?5)
              ${memberNameFilter(search, "?2")} ${roleFilter}
              ${tally ? "AND COALESCE(activity.posts, 0) >= ?6 AND (?7 IS NULL OR COALESCE(activity.posts, 0) <= ?7)" : ""}
        ), page AS MATERIALIZED (
            SELECT * FROM matches WHERE ?8 IS NULL OR (${column}, user_id) ${direction === "ASC" ? ">" : "<"} (?8, ?9)
            ORDER BY ${column} ${direction}, user_id ${direction} LIMIT ?10
        )
        SELECT page.user_id, page.joined_at, totals.matched_count,
            ${tally ? "page.message_count" : "(SELECT COUNT(*) FROM messages WHERE user_id = page.user_id AND channel_id IN chats)"} AS message_count,
            (SELECT json_group_array(role_id) FROM role_members WHERE server_id = ?1 AND user_id = page.user_id) AS role_ids
        FROM (SELECT COUNT(*) AS matched_count FROM matches) totals LEFT JOIN page ON true
        ORDER BY page.${column} ${direction}, page.user_id ${direction}
    `, [serverId, search, roleId, from, before, min ?? 0, max, value ? Number(value) : null,
        user ? Number(user) : null, membersPageSize + 1]);
    const page = rows[0].user_id === null ? [] : rows.slice(0, membersPageSize);
    const last = page.at(-1);
    return {
        page, roles, matched_count: rows[0].matched_count,
        next_cursor: rows.length > membersPageSize ? `${sort}:${last[column]}:${last.user_id}` : null
    };
}

function mountServerRoutes(app, { notifyServerRemoval, notifyServerChange, peerProfileImage, isUserOnline, onlineUserIds }) {
    app.get("/api/servers", requireAuth, async (req, res) => {
        const servers = await all(`
            SELECT ${serverFields}, ${roleGrantsSql("servers", "servers.id", "server_members.user_id")} AS grants
            FROM server_members
            JOIN servers ON servers.id = server_members.server_id
            ${firstChannel}
            WHERE server_members.user_id = ?
            ORDER BY servers.id;
        `, [req.user.id]);
        res.json({ servers: servers.map((server) => toServer(server, req.user.id)) });
    });

    app.post("/api/servers", requireAuth, async (req, res) => {
        const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
        if (!name || name.length > 64) {
            return res.status(400).json({ error: "Enter a server name between 1 and 64 characters." });
        }
        const channel = channelName(req.body?.channel_name ?? defaultChannelName);
        if (!channel) {
            return res.status(400).json({ error: "Use letters, numbers, spaces or hyphens in the channel name." });
        }
        const icon = readIcon(req.body?.icon);
        if (icon === undefined) return res.status(400).json({ error: "The server icon could not be saved." });
        const creationKey = req.body?.creation_key ?? null;
        if (creationKey !== null && (typeof creationKey !== "string" || !/^[a-f0-9-]{36}$/.test(creationKey))) {
            return res.status(400).json({ error: "The server setup session is invalid." });
        }
        const createdAt = Date.now();
        const result = await withWriteTransaction(async (write, read) => {
            const inviteCode = await allocateInviteCode(read);
            const server = await write(`
                INSERT INTO servers (name, owner_user_id, invite_code, created_at, icon, creation_key)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(owner_user_id, creation_key) DO NOTHING;
            `, [name, req.user.id, inviteCode, createdAt, icon, creationKey]);
            if (server.changes) {
                await createTextChannel(write, read, server.lastID, channel, createdAt, inviteCode);
            }
            const row = await read(`
                SELECT ${serverFields} FROM servers ${firstChannel}
                WHERE servers.owner_user_id = ? AND (servers.id = ? OR servers.creation_key = ?);
            `, [req.user.id, server.changes ? server.lastID : null, creationKey]);
            return { server: row, created: Boolean(server.changes) };
        });
        return res.status(result.created ? 201 : 200).json({ server: toServer(result.server, req.user.id) });
    });

    app.post("/api/servers/join", requireAuth, async (req, res) => {
        const inviteCode = typeof req.body?.invite_code === "string" ? req.body.invite_code.trim() : "";
        if (!shortInvitePattern.test(inviteCode) && !legacyInvitePattern.test(inviteCode)) {
            return res.status(400).json({ error: "Enter a valid server invite code." });
        }
        const joined = await withWriteTransaction(async (write, read) => {
            const invited = await findInvitedChannel(read, inviteCode);
            if (!invited) return null;
            if (await read("SELECT 1 FROM server_bans WHERE server_id = ? AND user_id = ?", [invited.server_id, req.user.id])) {
                return { banned: true };
            }
            await write(`
                INSERT INTO server_members (server_id, user_id, joined_at)
                VALUES (?, ?, ?)
                ON CONFLICT(server_id, user_id) DO NOTHING;
            `, [invited.server_id, req.user.id, Date.now()]);
            const server = await read(`
                SELECT ${serverFields}, ${roleGrantsSql("servers", "servers.id", "?2")} AS grants
                FROM servers ${firstChannel} WHERE servers.id = ?1;
            `, [invited.server_id, req.user.id]);
            return { server, channel: { id: invited.id, name: invited.name, channel_id: invited.channel_id } };
        });
        if (!joined) {
            return res.status(404).json({ error: "No server matches that invite code." });
        }
        if (joined.banned) return res.status(403).json({ error: "You are banned from this server." });
        return res.json({ server: toServer(joined.server, req.user.id), channel: joined.channel });
    });

    app.delete("/api/servers/:id/membership", requireAuth, async (req, res) => {
        const serverId = Number(req.params.id);
        if (!Number.isSafeInteger(serverId) || serverId < 1) return res.status(404).json({ error: "Server not found." });
        const userId = req.user.id;
        const result = await withWriteTransaction(async (write, read) => {
            const membership = await readServerMembership(read, serverId, userId);
            if (!membership?.member_id) return { status: 404, error: "Server not found." };
            if (membership.owner_user_id === userId) return { status: 403, error: "The server owner cannot leave the server." };
            const channelIds = await readServerChatIds(read, serverId);
            await write("DELETE FROM server_members WHERE server_id = ? AND user_id = ?", [serverId, userId]);
            return { channelIds };
        });
        if (result.error) return res.status(result.status).json({ error: result.error });
        notifyServerRemoval?.({ serverId, userIds: [userId], channelIds: result.channelIds });
        return res.json({ ok: true });
    });

    app.delete("/api/servers/:id", requireAuth, async (req, res) => {
        const serverId = Number(req.params.id);
        if (!Number.isSafeInteger(serverId) || serverId < 1) return res.status(404).json({ error: "Server not found." });
        const userId = req.user.id;
        const result = await withWriteTransaction(async (write, read) => {
            const membership = await readServerMembership(read, serverId, userId);
            if (membership?.owner_user_id !== userId) {
                return membership?.member_id
                    ? { status: 403, error: "Only the owner can delete the server." }
                    : { status: 404, error: "Server not found." };
            }
            const channelIds = await readServerChatIds(read, serverId);
            const members = await read("SELECT json_group_array(user_id) AS ids FROM server_members WHERE server_id = ?", [serverId]);
            const userIds = [...new Set([userId, ...JSON.parse(members.ids)])];
            // Early databases could have a membership table without a foreign key.
            await write("DELETE FROM server_members WHERE server_id = ?", [serverId]);
            await write("DELETE FROM servers WHERE id = ?", [serverId]);
            return { channelIds, userIds };
        });
        if (result.error) return res.status(result.status).json({ error: result.error });
        notifyServerRemoval?.({ serverId, ...result });
        return res.json({ ok: true });
    });

    app.get("/api/servers/:id/icon", requireAuth, async (req, res) => {
        const server = await get(`
            SELECT servers.icon FROM servers
            JOIN server_members ON server_members.server_id = servers.id
            WHERE servers.id = ? AND server_members.user_id = ?;
        `, [req.params.id, req.user.id]);
        if (!server?.icon) return res.status(404).end();
        const type = server.icon.toString("ascii", 0, 3) === "GIF" ? "gif" : "png";
        return res.type(type).set("Cache-Control", "private, no-cache").send(server.icon);
    });

    app.get("/api/servers/:id/channels", requireAuth, async (req, res) => {
        const channels = await all(`
            SELECT server_channels.id, server_channels.name, channels.id AS channel_id
            FROM server_members
            LEFT JOIN server_channels ON server_channels.server_id = server_members.server_id
            LEFT JOIN channels ON channels.server_channel_id = server_channels.id
            WHERE server_members.server_id = ? AND server_members.user_id = ?
            ORDER BY server_channels.id
        `, [req.params.id, req.user.id]);
        if (!channels.length) return res.status(404).json({ error: "Server not found." });
        const permissions = await permissionsFor("servers", req.params.id, req.user.id);
        return res.json({ channels: channels.filter((channel) => channel.channel_id !== null), permissions });
    });

    app.post("/api/servers/:id/channels", requireAuth, async (req, res) => {
        const serverId = Number(req.params.id);
        if (!Number.isSafeInteger(serverId) || serverId < 1) return res.status(404).json({ error: "Server not found." });
        const name = channelName(req.body?.name);
        if (!name) return res.status(400).json({ error: "Use up to 48 letters, numbers, spaces or hyphens in the channel name." });
        const result = await serverUpdate(serverId, req.user.id, "create_channels", async (write, read) => {
            if (await read("SELECT 1 FROM server_channels WHERE server_id = ? AND name = ?", [serverId, name])) {
                return { status: 409, error: "A channel with that name already exists." };
            }
            const empty = !await read("SELECT 1 FROM server_channels WHERE server_id = ? LIMIT 1", [serverId]);
            const channel = await createTextChannel(write, read, serverId, name, Date.now());
            if (empty) await syncFirstInvite(write, read, serverId);
            return { channel };
        });
        if (result.error) return res.status(result.status).json({ error: result.error });
        await notifyServerChange({ type: "server_channels_changed", serverId, createdChannelId: result.channel.id });
        return res.status(201).json(result);
    });

    app.delete("/api/servers/:id/channels/:channelId", requireAuth, async (req, res) => {
        const serverId = Number(req.params.id);
        const channelId = Number(req.params.channelId);
        if (!Number.isSafeInteger(serverId) || serverId < 1 || !Number.isSafeInteger(channelId) || channelId < 1) {
            return res.status(404).json({ error: "Channel not found." });
        }
        const result = await serverUpdate(serverId, req.user.id, "delete_channels", async (write, read) => {
            const row = await read(`
                SELECT chat.id, channel.id = (SELECT MIN(id) FROM server_channels WHERE server_id = ?1) AS is_first
                FROM server_channels channel JOIN channels chat ON chat.server_channel_id = channel.id
                WHERE channel.server_id = ?1 AND channel.id = ?2
            `, [serverId, channelId]);
            if (!row) return { status: 404, error: "Channel not found." };
            // Foreign keys remove this channel's invite, chat and messages together.
            await write("DELETE FROM server_channels WHERE id = ? AND server_id = ?", [channelId, serverId]);
            if (row.is_first) await syncFirstInvite(write, read, serverId);
            return { chatId: row.id };
        });
        if (result.error) return res.status(result.status).json({ error: result.error });
        await notifyServerChange({ type: "server_channels_changed", serverId, deletedChannelId: channelId }, result.chatId);
        return res.json({ ok: true });
    });

    app.get("/api/servers/:id/rules", requireAuth, async (req, res) => {
        const row = await get(`
            SELECT s.overview_settings, r.rules, r.blocks_json FROM servers s
            JOIN server_members m ON m.server_id = s.id
            LEFT JOIN server_rules r ON r.server_id = s.id
            WHERE s.id = ? AND m.user_id = ?
        `, [req.params.id, req.user.id]);
        if (!row) return res.status(404).json({ error: "Server not found." });
        const background = overviewSettings(JSON.parse(row.overview_settings))?.background ?? null;
        return res.set("Cache-Control", "private, no-store").json({ ...publishedRules(row), background });
    });

    app.get("/api/servers/:id/overview", requireAuth, async (req, res) => {
        const overview = await serverOverview(get, req.params.id, req.user.id, onlineUserIds);
        if (!overview) return res.status(404).json({ error: "Server not found." });
        return res.set("Cache-Control", "private, no-store").json(overview);
    });

    app.put("/api/servers/:id/overview", requireAuth, async (req, res) => {
        const serverId = Number(req.params.id);
        if (!Number.isSafeInteger(serverId) || serverId < 1) return res.status(404).json({ error: "Server not found." });
        const settings = overviewSettings(req.body);
        if (!settings) return res.status(400).json({ error: "Check the selected statistics and background." });
        const result = await serverUpdate(serverId, req.user.id, null, async (write, read) => {
            await write("UPDATE servers SET overview_settings = ? WHERE id = ?", [JSON.stringify(settings), serverId]);
            return serverOverview(read, serverId, req.user.id, onlineUserIds);
        });
        if (result.error) return res.status(result.status).json({ error: result.error });
        await notifyServerChange({ type: "server_overview_changed", serverId });
        return res.set("Cache-Control", "private, no-store").json(result);
    });

    app.post("/api/servers/:serverId/channels/:channelId/invites", requireAuth, async (req, res) => {
        const serverId = Number(req.params.serverId);
        const channelId = Number(req.params.channelId);
        if (!Number.isSafeInteger(serverId) || serverId < 1 || !Number.isSafeInteger(channelId) || channelId < 1) {
            return res.status(404).json({ error: "Channel not found." });
        }
        const result = await serverUpdate(serverId, req.user.id, "invite", async (write, read) => {
            const channel = await read(`
                SELECT invite.code
                FROM server_channels AS channel
                LEFT JOIN server_channel_invites AS invite ON invite.server_channel_id = channel.id
                WHERE channel.server_id = ? AND channel.id = ?;
            `, [serverId, channelId]);
            if (!channel) return { status: 404, error: "Channel not found." };
            if (channel.code) return { code: channel.code };
            const code = await allocateInviteCode(read);
            await saveChannelInvite(write, channelId, code);
            return { code };
        });
        if (result.error) return res.status(result.status).json({ error: result.error });
        return res.json({ invite_code: result.code });
    });

    async function listMembers(req, res, settings) {
        res.set("Cache-Control", "private, no-store");
        const { q = "" } = req.query;
        if (typeof q !== "string" || q.length > 80) return res.status(400).json({ error: "Invalid member search." });
        const search = q.trim();
        const membership = await get(`
            SELECT membership.user_id AS id, s.owner_user_id, membership.user_id = s.owner_user_id AS is_owner,
                CASE WHEN membership.user_id = s.owner_user_id THEN 256
                     ELSE ${prioritySql("s.id", "membership.user_id")} END AS priority,
                ${roleGrantsSql("servers", "s.id", "membership.user_id")} AS grants,
                (SELECT COUNT(*) FROM server_members AS roster WHERE roster.server_id = membership.server_id) AS member_count
            FROM server_members AS membership JOIN servers s ON s.id = membership.server_id
            WHERE membership.server_id = ? AND membership.user_id = ?;
        `, [req.params.id, req.user.id]);
        if (!membership) return res.status(404).json({ error: "Server not found." });
        const rights = effectivePermissions("servers", membership.is_owner, membership.grants);
        const canTimeout = rights.timeout_members;
        let directory, filter, cursor;
        if (settings) {
            if (!(rights.warn_members || canTimeout || rights.kick_members || rights.ban_members)) {
                return res.status(403).json({ error: "You don’t have permission to manage members in this server." });
            }
            directory = await filteredMembers(req.params.id, search, req.query);
            if (directory.error) return res.status(directory.status).json({ error: directory.error });
            filter = "AND server_members.user_id IN (SELECT value FROM json_each(?2))";
            cursor = JSON.stringify(directory.page.map(row => row.user_id));
        } else {
            cursor = Number(req.query.after ?? 0);
            if (!Number.isSafeInteger(cursor) || cursor < 0) return res.status(400).json({ error: "Invalid member cursor." });
            filter = "AND server_members.user_id > ?2 " + memberNameFilter(search, "?7");
        }
        const rows = await all(`
            SELECT users.id, ${memberUsername} AS username,
                   users.display_name, users.discriminator, users.status_text, users.profile_surfaces,
                   CASE WHEN users.id = ?3 THEN 256 ELSE ${prioritySql("server_members.server_id", "users.id")} END AS priority,
                   t.until AS timeout_until, ${issuerFields},
                   ${displayRoleSql("servers", "server_members.server_id", "users.id")} AS display_role,
                   avatar.revision AS avatar_revision, avatar.content_type AS avatar_type, avatar.crop_json AS avatar_crop_json
            FROM server_members
            JOIN users ON users.id = server_members.user_id
            LEFT JOIN user_profile_images avatar ON avatar.user_id = users.id AND avatar.kind = 'avatar'
            LEFT JOIN server_timeouts t ON t.server_id = server_members.server_id AND t.user_id = users.id
                AND t.until > ?4 AND (?5 OR t.user_id = ?6)
            LEFT JOIN server_moderation_log history ON history.id = t.log_id
            WHERE server_members.server_id = ?1 ${filter}
            ORDER BY server_members.user_id LIMIT ?8;
        `, [req.params.id, cursor, membership.owner_user_id, Date.now(), canTimeout, req.user.id, search, membersPageSize + 1]);
        const members = rows.slice(0, membersPageSize).map(({ avatar_revision, avatar_type, avatar_crop_json, profile_surfaces,
            actor_id, actor_priority, current_priority, ...member }) => ({
            ...member,
            is_owner: member.id === membership.owner_user_id,
            can_clear_timeout: Boolean(member.timeout_until && canTimeout && membership.priority > member.priority &&
                canReverse(membership, { actor_id, actor_priority, current_priority })),
            display_role: JSON.parse(member.display_role),
            is_online: member.id === req.user.id || isUserOnline(member.id),
            profile_surfaces: readProfileSurfaces(profile_surfaces, { peer: true }),
            media: {
                avatar: peerProfileImage(member.id, "avatar", {
                    revision: avatar_revision, content_type: avatar_type, crop_json: avatar_crop_json
                })
            }
        }));
        if (directory) {
            const { page, ...info } = directory;
            const byId = new Map(members.map(member => [member.id, member]));
            const results = [];
            for (const row of page) {
                const member = byId.get(row.user_id);
                if (!member) continue; // Left between the search and the profile lookup.
                const assigned = new Set(JSON.parse(row.role_ids));
                results.push({
                    ...member, joined_at: row.joined_at, message_count: row.message_count,
                    roles: info.roles.filter(role => assigned.has(role.id))
                });
            }
            return res.json({ ...info, members: results, member_count: membership.member_count });
        }
        return res.json({
            members, member_count: membership.member_count, next_cursor: rows.length > membersPageSize ? members.at(-1).id : null
        });
    }
    app.get("/api/servers/:id/members", requireAuth, (req, res, next) => listMembers(req, res, false).catch(next));
    app.get("/api/servers/:id/moderation/members", requireAuth, (req, res, next) => listMembers(req, res, true).catch(next));
}

module.exports = { initServers, mountServerRoutes };
