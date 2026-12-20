require("dotenv").config();

const express = require("express");
const http = require("http");
const path = require("path");
const session = require("express-session");
const { WebSocketServer } = require("ws");
const SQLiteStore = require("connect-sqlite3")(session);
const argon2 = require("argon2");
const crypto = require("crypto");

const { dataDirectory, run, get, all, init, withWriteTransaction, createGroupForUser, openDmChannel, MAX_GROUPS_PER_USER, GROUP_LIMIT_REACHED } = require("./db");
const { sendOtp, sendUsername, isSmtpConfigured } = require("./mailer");
const { loginLimiter, registerLimiter, resetLimiter } = require("./rateLimit");
const { requireAuth, requirePageAuth, requireRecentAuth } = require("./auth");
const { initPasswordSecurity, mountPasswordSecurity, limitPasswordConfirmation, issueResetCode, resetPassword } = require("./passwordSecurity");
const { initServers, mountServerRoutes } = require("./servers");
const { mountModerationRoutes } = require("./moderation");
const { initRoles, mountRoleRoutes, permissionsFor, permissionsForChannel,
    effectivePermissions, roleGrantsSql, displayRoleSql, channelPermissionSql } = require("./roles");
const { containsPing } = require("../../frontend/js/chat-formatting");
const { mountFriendCodeRoutes } = require("./friendCodes");
const { allocateInviteCode, normalizeGroupInvite } = require("./inviteCodes");
const { mountMentionRoutes, resolveMentions } = require("./mentions");
const { validateGroupChatBackground, readGroupChatBackground } = require("./validate");
const { validateProfileSurfaces, readProfileSurfaces } = require("./validate");
const { profileImageTypes, isValidProfileImage, maxImageBytes, readInlineImage } = require("./validate");
const { normalizeUsername, normalizeEmail, normalizeDiscriminator, normalizeMessageSurfacePattern, normalizeMessageSurfaceColor, isValidUsername, isValidDiscriminator, isValidMessageSurfacePattern, isValidMessageSurfaceColor, isValidEmailNode, validatePassword } = require("./validate");

const app = express();
const asyncHandler = (handler) => (req, res, next) =>
    Promise.resolve(handler(req, res, next)).catch(next);

for (const method of ["get", "post", "put", "patch", "delete"]) {
    const original = app[method].bind(app);
    app[method] = (...args) => {
        const wrapped = args.map((arg) => {
            if (typeof arg !== "function") {
                return arg;
            }
            return arg.constructor?.name === "AsyncFunction" ? asyncHandler(arg) : arg;
        });
        return original(...wrapped);
    };
}

const PORT = process.env.PORT || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET || "";
const SESSION_NAME = process.env.SESSION_NAME || "omexi.sid";
const JSON_BODY_LIMIT = process.env.JSON_BODY_LIMIT || "35mb";
const TRUST_PROXY_HOPS = Number(process.env.TRUST_PROXY_HOPS || 0);
const DEFAULT_MESSAGE_SURFACE_PATTERN = "none";
const DEFAULT_MESSAGE_SURFACE_COLOR = "#F8F5EF";
const DEFAULT_MESSAGE_SURFACE_COLOR_2 = "#D87A52";
const DEFAULT_MESSAGE_SURFACE_COLOR_3 = "#B3613F";
const DEFAULT_MESSAGE_SURFACE_COLOR_4 = "#1B1C1F";
const DEFAULT_MESSAGE_SURFACE_COLOR_5 = "#3F85FF";
const TEMPLATE_DEVELOPER_USERNAME = "zimble";
const TEMPLATE_DEVELOPER_DISCRIMINATOR = "0000";
const TEMPLATE_DEVELOPER_USER_ID = process.env.TEMPLATE_DEVELOPER_USER_ID;

if (!SESSION_SECRET || SESSION_SECRET.length < 16) {
    console.error("SESSION_SECRET is missing or too short. Set it in .env to at least 16 characters.");
    process.exit(1);
}

if (!Number.isSafeInteger(TRUST_PROXY_HOPS) || TRUST_PROXY_HOPS < 0) {
    throw new Error("TRUST_PROXY_HOPS must be a non-negative integer.");
}
app.set("trust proxy", TRUST_PROXY_HOPS);

app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
});
app.use(express.json({ limit: JSON_BODY_LIMIT }));
app.use(express.urlencoded({ extended: true, limit: JSON_BODY_LIMIT }));

const sessionMiddleware = session({
        name: SESSION_NAME,
        secret: SESSION_SECRET,
        resave: false,
        saveUninitialized: false,
        store: new SQLiteStore({
            db: "omexi-sessions.db",
            dir: dataDirectory || __dirname
        }),
        cookie: {
            httpOnly: true,
            sameSite: "lax",
            secure: process.env.NODE_ENV === "production"
        }
    });

const frontendPath = path.join(__dirname, "..", "..", "frontend");
// Keep old DM links on the current app rather than the duplicated legacy editor.
app.get("/dm.html", (req, res) => res.redirect("/home.html?view=dm"));
app.get("/home.html", sessionMiddleware, requirePageAuth);
app.use(
    express.static(frontendPath, {
        etag: false,
        lastModified: false,
        setHeaders: (res) => {
            res.setHeader("Cache-Control", "no-store");
        }
    })
);

app.use(sessionMiddleware);
mountServerRoutes(app, {
    notifyServerRemoval, notifyServerChange, peerProfileImage, onlineUserIds,
    isUserOnline: (userId) => isUserOnline(userId)
});
mountModerationRoutes(app, { notifyServerRemoval, notifyModerationChange });

// The session store and user database are separate. Track revocations while
// the async WebSocket handshake is reading either of them.
let sessionRevision = 0;
function closeSessionSockets(sessionId) {
    sessionRevision++;
    for (const client of wss.clients) {
        if (client.sessionId === sessionId) client.close(1008, "Session expired");
    }
}

function closePasswordSessions(userId, version, retainedSessionId = null) {
    sessionRevision++;
    for (const client of wss.clients) {
        if (client.userId !== userId || client.sessionVersion > version) continue;
        if (retainedSessionId && client.sessionId === retainedSessionId && client.sessionVersion === version) {
            client.sessionVersion = version + 1;
        } else {
            client.close(1008, "Session expired");
        }
    }
}

const regenerateSession = (req) =>
    new Promise((resolve, reject) => {
        if (!req.session) {
            resolve();
            return;
        }
        const oldSession = req.session.userId && req.sessionID;
        req.session.regenerate((error) => {
            if (error) {
                reject(error);
                return;
            }
            if (oldSession) closeSessionSockets(oldSession);
            resolve();
        });
    });

const saveSession = (req) =>
    new Promise((resolve, reject) => {
        if (!req.session) {
            resolve();
            return;
        }
        req.session.save((error) => {
            if (error) {
                reject(error);
                return;
            }
            resolve();
        });
    });

const destroySession = (req) =>
    new Promise((resolve, reject) => {
        if (!req.session) {
            resolve();
            return;
        }
        req.session.destroy((error) => {
            if (error) {
                reject(error);
                return;
            }
            resolve();
        });
    });

const publicUsernameSql = "COALESCE(NULLIF(public_username, ''), username) COLLATE NOCASE";

const getUserByPublicUsername = (username) =>
    get(
        `SELECT * FROM users WHERE ${publicUsernameSql} = ? ORDER BY id ASC LIMIT 1`,
        [username]
    );

const getUsersByPublicUsername = (username) =>
    all(
        `SELECT * FROM users WHERE ${publicUsernameSql} = ? ORDER BY id ASC`,
        [username]
    );

const getUserByHandle = (username, discriminator, read = get) =>
    read(
        `SELECT * FROM users WHERE ${publicUsernameSql} = ? AND discriminator = ? LIMIT 1`,
        [username, discriminator]
    );

const getUserByEmail = (email, read = get) => read("SELECT * FROM users WHERE email = ?", [email]);
const getUserById = (id) => get("SELECT * FROM users WHERE id = ?", [id]);

const formatUserHandle = (username, discriminator) => `${username}#${discriminator || "0000"}`;
const getMessageSurfaceSettings = (user) => ({
    message_surface_pattern: normalizeMessageSurfacePattern(user?.message_surface_pattern || DEFAULT_MESSAGE_SURFACE_PATTERN),
    message_surface_color: isValidMessageSurfaceColor(user?.message_surface_color || "")
        ? normalizeMessageSurfaceColor(user.message_surface_color)
        : DEFAULT_MESSAGE_SURFACE_COLOR,
    message_surface_color_2: isValidMessageSurfaceColor(user?.message_surface_color_2 || "")
        ? normalizeMessageSurfaceColor(user.message_surface_color_2)
        : DEFAULT_MESSAGE_SURFACE_COLOR_2,
    message_surface_color_3: isValidMessageSurfaceColor(user?.message_surface_color_3 || "")
        ? normalizeMessageSurfaceColor(user.message_surface_color_3)
        : DEFAULT_MESSAGE_SURFACE_COLOR_3,
    message_surface_color_4: isValidMessageSurfaceColor(user?.message_surface_color_4 || "")
        ? normalizeMessageSurfaceColor(user.message_surface_color_4)
        : DEFAULT_MESSAGE_SURFACE_COLOR_4,
    message_surface_color_5: isValidMessageSurfaceColor(user?.message_surface_color_5 || "")
        ? normalizeMessageSurfaceColor(user.message_surface_color_5)
        : DEFAULT_MESSAGE_SURFACE_COLOR_5
});

const parseUserHandle = (rawUsername = "", rawDiscriminator = "") => {
    const normalizedDiscriminator = normalizeDiscriminator(rawDiscriminator);
    const raw = typeof rawUsername === "string" ? rawUsername.trim() : "";
    if (!raw) {
        return {
            username: "",
            discriminator: normalizedDiscriminator
        };
    }
    if (!normalizedDiscriminator && raw.includes("#")) {
        const parts = raw.split("#");
        const trailing = normalizeDiscriminator(parts.pop());
        if (parts.length && isValidDiscriminator(trailing)) {
            return {
                username: parts.join("#").trim(),
                discriminator: trailing
            };
        }
    }
    return {
        username: raw,
        discriminator: normalizedDiscriminator
    };
};

const buildInternalUsername = async (publicUsername, discriminator, read) => {
    const base = `${normalizeUsername(publicUsername)}~${discriminator}`;
    let candidate = base;
    let suffix = 1;
    while (await read("SELECT 1 FROM users WHERE username = ?", [candidate])) {
        candidate = `${base}~${suffix}`;
        suffix += 1;
    }
    return candidate;
};

const getAvailableDiscriminator = async (publicUsername, preferred, readAll) => {
    const rows = await readAll(
        `SELECT discriminator FROM users WHERE ${publicUsernameSql} = ?`,
        [publicUsername]
    );
    const taken = new Set(rows.map((row) => row.discriminator));
    if (preferred && !taken.has(preferred)) {
        return preferred;
    }
    for (let value = 0; value <= 9999; value += 1) {
        const candidate = String(value).padStart(4, "0");
        if (!taken.has(candidate)) {
            return candidate;
        }
    }
    return null;
};

const resolveUserByIdentifier = async (rawIdentifier = "") => {
    if (typeof rawIdentifier !== "string") {
        return null;
    }
    const raw = rawIdentifier.trim();
    if (!raw) {
        return null;
    }
    if (raw.includes("@")) {
        return getUserByEmail(normalizeEmail(raw));
    }
    const { username, discriminator } = parseUserHandle(raw);
    if (!isValidUsername(username)) {
        return null;
    }
    if (discriminator) {
        if (!isValidDiscriminator(discriminator)) {
            return null;
        }
        return getUserByHandle(username, discriminator);
    }
    const matches = await getUsersByPublicUsername(username);
    return matches.length === 1 ? matches[0] : null;
};

const toProfile = (user) => ({
    id: user.id,
    username: user.public_username || user.username,
    display_name: user.display_name || user.public_username || user.username,
    discriminator: user.discriminator,
    email: user.email,
    status_text: user.status_text || "",
    can_publish_group_layout_templates: isTemplateDeveloper(user),
    profile_surfaces: readProfileSurfaces(user.profile_surfaces),
    ...getMessageSurfaceSettings(user)
});

const toPublicIdentity = (user) => ({
    id: user.id,
    username: user.public_username || user.username,
    display_name: user.display_name || user.public_username || user.username,
    discriminator: user.discriminator,
    status_text: user.status_text || "",
    ...getMessageSurfaceSettings(user)
});

const toFriendRequestSummary = (row) => ({
    id: row.id,
    created_at: row.created_at,
    updated_at: row.updated_at,
    user_id: row.user_id,
    username: row.public_username,
    display_name: row.display_name,
    discriminator: row.discriminator,
    status_text: row.status_text || "",
    avatar: peerProfileImage(row.user_id, "avatar", row),
    ...getMessageSurfaceSettings(row)
});

const toFriendSummary = (row) => ({
    user_id: row.user_id,
    username: row.public_username,
    display_name: row.display_name,
    discriminator: row.discriminator,
    status_text: row.status_text || "",
    is_online: isUserOnline(row.user_id),
    avatar: peerProfileImage(row.user_id, "avatar", row),
    ...getMessageSurfaceSettings(row)
});

const toGroupLayoutTemplate = (row) => ({
    id: String(row.id),
    name: row.name,
    layout_json: row.layout_json || "",
    gradient_mode: row.gradient_mode || "gradient",
    gradient_start: row.gradient_start || "#f7c29a",
    gradient_end: row.gradient_end || "#d87a52",
    created_at: row.created_at,
    created_by_user_id: row.created_by_user_id
});

const isTemplateDeveloper = (user) => {
    if (process.env.NODE_ENV === "production" || TEMPLATE_DEVELOPER_USER_ID) {
        return Boolean(user && TEMPLATE_DEVELOPER_USER_ID === String(user.id));
    }
    const username = normalizeUsername(user?.public_username || user?.username || "");
    const discriminator = normalizeDiscriminator(user?.discriminator || "");
    return username === TEMPLATE_DEVELOPER_USERNAME && discriminator === TEMPLATE_DEVELOPER_DISCRIMINATOR;
};

const getFriendPairIds = (userIdA, userIdB) =>
    userIdA < userIdB ? [userIdA, userIdB] : [userIdB, userIdA];

const getFriendship = (userIdA, userIdB) => {
    const [userOneId, userTwoId] = getFriendPairIds(userIdA, userIdB);
    return get(
        "SELECT * FROM friends WHERE user_one_id = ? AND user_two_id = ? LIMIT 1",
        [userOneId, userTwoId]
    );
};

const createFriendship = async (userIdA, userIdB) => {
    const [userOneId, userTwoId] = getFriendPairIds(userIdA, userIdB);
    await run(
        "INSERT OR IGNORE INTO friends (user_one_id, user_two_id, created_at) VALUES (?, ?, ?)",
        [userOneId, userTwoId, Date.now()]
    );
};

const loadFriends = (userId) =>
    all(
        `SELECT u.id AS user_id,
                COALESCE(NULLIF(u.public_username, ''), u.username) AS public_username,
                COALESCE(NULLIF(u.display_name, ''), NULLIF(u.public_username, ''), u.username) AS display_name,
                u.discriminator,
                u.status_text,
                u.message_surface_pattern,
                u.message_surface_color,
                u.message_surface_color_2,
                u.message_surface_color_3,
                u.message_surface_color_4,
                u.message_surface_color_5,
                avatar.revision, avatar.content_type, avatar.crop_json
         FROM friends f
         JOIN users u ON u.id = CASE
             WHEN f.user_one_id = ? THEN f.user_two_id
             ELSE f.user_one_id
         END
         LEFT JOIN user_profile_images avatar ON avatar.user_id = u.id AND avatar.kind = 'avatar'
         WHERE f.user_one_id = ? OR f.user_two_id = ?
         ORDER BY display_name COLLATE NOCASE ASC`,
        [userId, userId, userId]
    );

const getPendingFriendRequest = (requesterUserId, recipientUserId) =>
    get(
        "SELECT * FROM friend_requests WHERE requester_user_id = ? AND recipient_user_id = ? LIMIT 1",
        [requesterUserId, recipientUserId]
    );

const loadIncomingFriendRequests = (userId) =>
    all(
        `SELECT fr.id, fr.created_at, fr.updated_at,
                u.id AS user_id,
                COALESCE(NULLIF(u.public_username, ''), u.username) AS public_username,
                COALESCE(NULLIF(u.display_name, ''), NULLIF(u.public_username, ''), u.username) AS display_name,
                u.discriminator,
                u.status_text,
                avatar.revision, avatar.content_type, avatar.crop_json
         FROM friend_requests fr
         JOIN users u ON u.id = fr.requester_user_id
         LEFT JOIN user_profile_images avatar ON avatar.user_id = u.id AND avatar.kind = 'avatar'
         WHERE fr.recipient_user_id = ?
         ORDER BY fr.created_at DESC`,
        [userId]
    );

const loadOutgoingFriendRequests = (userId) =>
    all(
        `SELECT fr.id, fr.created_at, fr.updated_at,
                u.id AS user_id,
                COALESCE(NULLIF(u.public_username, ''), u.username) AS public_username,
                COALESCE(NULLIF(u.display_name, ''), NULLIF(u.public_username, ''), u.username) AS display_name,
                u.discriminator,
                u.status_text,
                avatar.revision, avatar.content_type, avatar.crop_json
         FROM friend_requests fr
         JOIN users u ON u.id = fr.recipient_user_id
         LEFT JOIN user_profile_images avatar ON avatar.user_id = u.id AND avatar.kind = 'avatar'
         WHERE fr.requester_user_id = ?
         ORDER BY fr.created_at DESC`,
        [userId]
    );

const MAX_GROUP_MEMBERS = 50;
const isGroupLimitError = (error) => error?.code === "SQLITE_CONSTRAINT" && error.message.endsWith(GROUP_LIMIT_REACHED);
const sendGroupLimitError = (res) => res.status(409).json({
    code: GROUP_LIMIT_REACHED,
    error: `You can be a member of up to ${MAX_GROUPS_PER_USER} groups.`
});

const ensureGroupInviteCode = (groupId) => withWriteTransaction(async (write, read) => {
    const group = await read("SELECT invite_code FROM groups WHERE id = ?", [groupId]);
    if (!group || group.invite_code) return group?.invite_code;
    const inviteCode = await allocateInviteCode(read);
    await write("UPDATE groups SET invite_code = ? WHERE id = ?", [inviteCode, groupId]);
    return inviteCode;
});

const canReadChannel = async (userId, channelId) => (await permissionsForChannel(channelId, userId)).read_messages;
mountMentionRoutes(app, canReadChannel);
mountRoleRoutes(app, notifyRolesChanged);

const channelRooms = new Map();
const activeSocketUsers = new Map();
let membershipRevision = 0;
let pendingRoleChanges = Promise.resolve();

const markUserConnected = (userId) => {
    const key = String(userId || "");
    if (!key) {
        return;
    }
    activeSocketUsers.set(key, (activeSocketUsers.get(key) || 0) + 1);
};

const markUserDisconnected = (userId) => {
    const key = String(userId || "");
    if (!key || !activeSocketUsers.has(key)) {
        return;
    }
    const nextCount = (activeSocketUsers.get(key) || 1) - 1;
    if (nextCount <= 0) {
        activeSocketUsers.delete(key);
        return;
    }
    activeSocketUsers.set(key, nextCount);
};

const isUserOnline = (userId) => activeSocketUsers.has(String(userId || ""));

const addToRoom = (channelId, ws) => {
    const key = String(channelId);
    if (!channelRooms.has(key)) {
        channelRooms.set(key, new Set());
    }
    channelRooms.get(key).add(ws);
    ws.subscriptions.add(key);
};

const removeFromRoom = (channelId, ws) => {
    const key = String(channelId);
    const room = channelRooms.get(key);
    if (!room) {
        return;
    }
    room.delete(ws);
    if (room.size === 0) {
        channelRooms.delete(key);
    }
    ws.subscriptions.delete(key);
};

function notifyServerRemoval({ serverId, userIds, channelIds, action }) {
    membershipRevision += 1;
    const affected = new Set(userIds);
    const revokedRooms = new Set(channelIds.map(String));
    const notice = JSON.stringify({ type: "server_membership_changed", serverId, action });
    for (const client of wss.clients) {
        if (!affected.has(client.userId)) continue;
        for (const channelId of client.subscriptions) {
            if (revokedRooms.has(channelId)) removeFromRoom(channelId, client);
        }
        if (client.readyState === 1) client.send(notice);
    }
}

function onlineUserIds() {
    return Array.from(activeSocketUsers.keys(), Number);
}

// Notices only invalidate local state. Private reasons and the log are read
// through their authenticated endpoints, never broadcast to the server.
async function notifyModerationChange({ serverId, action, userId }) {
    if (!activeSocketUsers.size) return;
    if (action === "ack") {
        const notice = JSON.stringify({ type: "server_moderation_changed", serverId, personal: true });
        for (const client of wss.clients) {
            if (client.userId === userId && client.readyState === 1) client.send(notice);
        }
        return;
    }
    const roster = action === "kick" || action === "ban";
    const rules = action === "rules";
    const rows = await all(`
        SELECT m.user_id, s.owner_user_id, ${roleGrantsSql("servers", "s.id", "m.user_id")} AS grants
        FROM server_members m JOIN servers s ON s.id = m.server_id
        WHERE m.server_id = ? AND m.user_id IN (SELECT value FROM json_each(?))
    `, [serverId, JSON.stringify(onlineUserIds())]);
    const notices = new Map();
    for (const row of rows) {
        const rights = effectivePermissions("servers", row.user_id === row.owner_user_id, row.grants);
        const personal = userId === row.user_id;
        const staff = rights.view_mod_log || (rights.ban_members && ["ban", "unban"].includes(action)) ||
            (rights.timeout_members && ["timeout", "clear_timeout"].includes(action));
        if (staff || personal || roster || rules) {
            notices.set(row.user_id, JSON.stringify({ type: "server_moderation_changed", serverId, personal, roster, rules }));
        }
    }
    for (const client of wss.clients) {
        const notice = notices.get(client.userId);
        if (notice && client.readyState === 1) client.send(notice);
    }
}

async function notifyServerChange(event, deletedRoomId) {
    if (deletedRoomId) {
        // Recheck any pending subscription and release every socket in the deleted chat.
        membershipRevision += 1;
        for (const client of channelRooms.get(String(deletedRoomId)) || []) removeFromRoom(deletedRoomId, client);
    }
    if (!activeSocketUsers.size) return;
    const members = await all(`
        SELECT user_id FROM server_members
        WHERE server_id = ? AND user_id IN (SELECT value FROM json_each(?))
    `, [event.serverId, JSON.stringify(onlineUserIds())]);
    const affected = new Set(members.map((member) => member.user_id));
    const notice = JSON.stringify(event);
    for (const client of wss.clients) {
        if (client.readyState === 1 && affected.has(client.userId)) client.send(notice);
    }
}

// Only send the recipient's effective permissions. Revoke read subscriptions
// before delivering any messages queued while the permission query ran.
async function updateRoleSubscribers({ scope, id, userId, refreshMembers, memberId, display_role }) {
    const group = scope === "groups";
    const parent = group ? "group_id" : "server_id";
    const members = group ? "group_members" : "server_members";
    const [rows, rooms] = await Promise.all([
        all(`SELECT m.user_id, p.owner_user_id, ${roleGrantsSql(scope, "p.id", "m.user_id")} AS grants
             FROM ${members} m JOIN ${scope} p ON p.id = m.${parent}
             WHERE p.id = ? AND m.user_id IN (SELECT value FROM json_each(?))`,
            [id, JSON.stringify(userId ? [userId] : onlineUserIds())]),
        all(group ? "SELECT id FROM channels WHERE group_id = ?"
            : "SELECT id FROM channels WHERE server_channel_id IN (SELECT id FROM server_channels WHERE server_id = ?)", [id])
    ]);
    const affected = new Map(rows.map((row) => [row.user_id,
        effectivePermissions(scope, row.user_id === row.owner_user_id, row.grants)]));
    for (const client of wss.clients) {
        const permissions = affected.get(client.userId);
        if (!permissions || client.readyState !== 1) continue;
        if (!permissions.read_messages) {
            for (const room of rooms) removeFromRoom(room.id, client);
        }
        client.send(JSON.stringify({ type: "roles_changed", scope, id, permissions, refreshMembers, memberId, display_role }));
    }
}

function notifyRolesChanged(change) {
    membershipRevision++;
    if (!activeSocketUsers.size) return;
    pendingRoleChanges = pendingRoleChanges.then(() => updateRoleSubscribers(change)).catch((error) => {
        // Reconnect through the normal permission checks if a refresh fails.
        console.error("Could not refresh role subscriptions", error);
        for (const client of wss.clients) client.terminate();
    });
    return pendingRoleChanges;
}

const broadcastToRoom = async (channelId, payload) => {
    await pendingRoleChanges;
    const room = channelRooms.get(String(channelId));
    if (!room) {
        return;
    }
    const message = JSON.stringify(payload);
    room.forEach((client) => {
        if (client.readyState === 1) {
            client.send(message);
        }
    });
};

const broadcastToUser = (userId, payload) => {
    const message = JSON.stringify(payload);
    for (const client of wss.clients) {
        if (client.userId === userId && client.readyState === 1) client.send(message);
    }
};

const broadcastFriendChanges = (requesterUserId, recipientUserId) => {
    const event = { type: "friends_changed" };
    broadcastToUser(requesterUserId, event);
    broadcastToUser(recipientUserId, event);
};

mountFriendCodeRoutes(app, { broadcastFriendChanges, broadcastToUser });

app.post("/api/register", registerLimiter, async (req, res) => {
    const rawUsername = req.body?.username || "";
    const rawDiscriminator = req.body?.discriminator || "";
    const rawEmail = req.body?.email || "";
    const password = req.body?.password || "";

    const { username, discriminator: preferredDiscriminator } = parseUserHandle(rawUsername, rawDiscriminator);
    const email = normalizeEmail(rawEmail);

    if (!isValidUsername(username)) {
        return res.status(400).json({ error: "Invalid username" });
    }
    if (preferredDiscriminator && !isValidDiscriminator(preferredDiscriminator)) {
        return res.status(400).json({ error: "Invalid discriminator" });
    }
    if (!isValidEmailNode(email)) {
        return res.status(400).json({ error: "Invalid email" });
    }
    if (!validatePassword(password)) {
        return res.status(400).json({ error: "Invalid password" });
    }

    const reportDuplicateEmail = () => res.status(409).json({
        error: "Account already exists",
        fields: { email: true }
    });
    if (await getUserByEmail(email)) return reportDuplicateEmail();

    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    const { user, emailTaken } = await withWriteTransaction(async (write, read, readAll) => {
        if (await getUserByEmail(email, read)) return { emailTaken: true };
        const discriminator = await getAvailableDiscriminator(username, preferredDiscriminator, readAll);
        if (!discriminator) return {};
        const internalUsername = await buildInternalUsername(username, discriminator, read);
        const now = Date.now();
        const result = await write(
            "INSERT INTO users (username, public_username, discriminator, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [internalUsername, username, discriminator, email, passwordHash, now, now]
        );
        return { user: await read("SELECT * FROM users WHERE id = ?", [result.lastID]) };
    });
    if (emailTaken) return reportDuplicateEmail();
    if (!user) {
        return res.status(409).json({
            error: "No discriminators are available for that username.",
            fields: {
                username: true
            }
        });
    }

    await regenerateSession(req);
    req.session.userId = user.id;
    req.session.sessionVersion = user.session_version;
    await saveSession(req);

    return res.json({ user: toProfile(user) });
});

app.post("/api/login", loginLimiter, async (req, res) => {
    const rawUsername = req.body?.username || "";
    const rawDiscriminator = req.body?.discriminator || "";
    const password = req.body?.password || "";

    const { username, discriminator } = parseUserHandle(rawUsername, rawDiscriminator);
    if (!isValidUsername(username) || !password || (discriminator && !isValidDiscriminator(discriminator))) {
        return res.status(400).json({ error: "Invalid credentials" });
    }

    let user = null;
    if (discriminator) {
        user = await getUserByHandle(username, discriminator);
    } else {
        const matches = await getUsersByPublicUsername(username);
        if (matches.length === 1) {
            user = matches[0];
        }
    }
    if (!user) {
        return res.status(401).json({ error: "Invalid credentials" });
    }

    const ok = await argon2.verify(user.password_hash, password);
    if (!ok) {
        return res.status(401).json({ error: "Invalid credentials" });
    }

    await regenerateSession(req);
    req.session.userId = user.id;
    req.session.sessionVersion = user.session_version;
    await saveSession(req);

    return res.json({ user: toProfile(user) });
});

app.post("/api/logout", async (req, res) => {
    const sessionId = req.sessionID;
    await destroySession(req);
    closeSessionSockets(sessionId);
    res.clearCookie(SESSION_NAME);
    res.json({ ok: true });
});

app.get("/api/me", requireAuth, (req, res) => {
    res.json({ user: toProfile(req.user) });
});

app.get("/api/friends", requireAuth, async (req, res) => {
    const rows = await loadFriends(req.user.id);
    return res.json({ friends: rows.map(toFriendSummary) });
});

app.get("/api/friends/requests", requireAuth, async (req, res) => {
    const [incomingRows, outgoingRows] = await Promise.all([
        loadIncomingFriendRequests(req.user.id),
        loadOutgoingFriendRequests(req.user.id)
    ]);
    return res.json({
        incoming: incomingRows.map(toFriendRequestSummary),
        outgoing: outgoingRows.map(toFriendRequestSummary)
    });
});

app.get("/api/friends/suggestions", requireAuth, async (req, res) => {
    const limitParam = Number(req.query?.limit || 6);
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), 12) : 6;

    let rows = await all(
        `SELECT u.id,
                COALESCE(NULLIF(u.public_username, ''), u.username) AS public_username,
                COALESCE(NULLIF(u.display_name, ''), NULLIF(u.public_username, ''), u.username) AS display_name,
                u.discriminator,
                u.status_text,
                COUNT(DISTINCT gm_self.group_id) AS mutual_group_count
         FROM group_members gm_self
         JOIN group_members gm_other
           ON gm_other.group_id = gm_self.group_id
          AND gm_other.user_id != gm_self.user_id
         JOIN users u ON u.id = gm_other.user_id
         LEFT JOIN friend_requests fr_out
           ON fr_out.requester_user_id = ?
          AND fr_out.recipient_user_id = u.id
         LEFT JOIN friend_requests fr_in
           ON fr_in.requester_user_id = u.id
          AND fr_in.recipient_user_id = ?
         LEFT JOIN friends f
           ON ((f.user_one_id = ? AND f.user_two_id = u.id)
            OR (f.user_two_id = ? AND f.user_one_id = u.id))
         WHERE gm_self.user_id = ?
           AND fr_out.id IS NULL
           AND fr_in.id IS NULL
           AND f.id IS NULL
         GROUP BY u.id
         ORDER BY mutual_group_count DESC, display_name COLLATE NOCASE ASC
         LIMIT ?`,
        [req.user.id, req.user.id, req.user.id, req.user.id, req.user.id, limit]
    );

    if (!rows.length) {
        rows = await all(
            `SELECT u.id,
                    COALESCE(NULLIF(u.public_username, ''), u.username) AS public_username,
                    COALESCE(NULLIF(u.display_name, ''), NULLIF(u.public_username, ''), u.username) AS display_name,
                    u.discriminator,
                    u.status_text,
                    0 AS mutual_group_count
             FROM users u
             LEFT JOIN friend_requests fr_out
               ON fr_out.requester_user_id = ?
              AND fr_out.recipient_user_id = u.id
             LEFT JOIN friend_requests fr_in
               ON fr_in.requester_user_id = u.id
              AND fr_in.recipient_user_id = ?
             LEFT JOIN friends f
               ON ((f.user_one_id = ? AND f.user_two_id = u.id)
                OR (f.user_two_id = ? AND f.user_one_id = u.id))
             WHERE u.id != ?
               AND fr_out.id IS NULL
               AND fr_in.id IS NULL
               AND f.id IS NULL
             ORDER BY display_name COLLATE NOCASE ASC
             LIMIT ?`,
            [req.user.id, req.user.id, req.user.id, req.user.id, req.user.id, limit]
        );
    }

    const suggestions = rows.map((row) => ({
        ...toPublicIdentity(row),
        mutual_group_count: row.mutual_group_count || 0
    }));
    return res.json({ suggestions });
});

app.post("/api/friends/requests", requireAuth, async (req, res) => {
    const rawUsername = req.body?.username;
    const rawDiscriminator = req.body?.discriminator || "";
    if (typeof rawUsername !== "string") {
        return res.status(400).json({ error: "Invalid username" });
    }

    const { username, discriminator } = parseUserHandle(rawUsername, rawDiscriminator);
    if (!isValidUsername(username) || (discriminator && !isValidDiscriminator(discriminator))) {
        return res.status(400).json({ error: "Invalid username" });
    }

    const ownPublicUsername = req.user.public_username || req.user.username;
    if (normalizeUsername(username) === normalizeUsername(ownPublicUsername) &&
        (!discriminator || discriminator === req.user.discriminator)) {
        return res.status(400).json({ error: "Cannot send a request to yourself" });
    }

    let otherUser = null;
    if (discriminator) {
        otherUser = await getUserByHandle(username, discriminator);
    } else {
        const matches = await getUsersByPublicUsername(username);
        if (matches.length > 1) {
            return res.status(409).json({ error: "Multiple users share that username. Add a discriminator." });
        }
        otherUser = matches[0] || null;
    }

    if (!otherUser) {
        return res.status(404).json({ error: "User not found" });
    }

    const existingFriendship = await getFriendship(req.user.id, otherUser.id);
    if (existingFriendship) {
        return res.status(409).json({ error: "That person is already in your friends list." });
    }

    const outgoing = await getPendingFriendRequest(req.user.id, otherUser.id);
    if (outgoing) {
        return res.status(409).json({ error: "You already sent that person a friend request." });
    }

    const incoming = await getPendingFriendRequest(otherUser.id, req.user.id);
    if (incoming) {
        return res.status(409).json({ error: "That person already sent you a friend request." });
    }

    const now = Date.now();
    // A friend code might have been redeemed after the checks above.
    const result = await run(
        `INSERT INTO friend_requests (requester_user_id, recipient_user_id, created_at, updated_at)
         SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM friends WHERE user_one_id = ? AND user_two_id = ?)`,
        [req.user.id, otherUser.id, now, now, ...getFriendPairIds(req.user.id, otherUser.id)]
    );
    if (!result.changes) return res.status(409).json({ error: "That person is already in your friends list." });
    broadcastFriendChanges(req.user.id, otherUser.id);

    return res.status(201).json({
        request: {
            ...toPublicIdentity(otherUser),
            id: result.lastID,
            created_at: now,
            updated_at: now,
            user_id: otherUser.id
        }
    });
});

app.delete("/api/friends/requests/:id", requireAuth, async (req, res) => {
    const requestId = Number(req.params.id);
    if (!Number.isFinite(requestId)) {
        return res.status(400).json({ error: "Invalid request" });
    }

    const request = await get("SELECT * FROM friend_requests WHERE id = ? LIMIT 1", [requestId]);
    if (!request) {
        return res.status(404).json({ error: "Friend request not found" });
    }
    if (request.requester_user_id !== req.user.id) {
        return res.status(403).json({ error: "Forbidden" });
    }

    const deleted = await run("DELETE FROM friend_requests WHERE id = ?", [requestId]);
    if (deleted.changes > 0) {
        broadcastFriendChanges(request.requester_user_id, request.recipient_user_id);
    }
    return res.json({ ok: true });
});

app.post("/api/friends/requests/:id/accept", requireAuth, async (req, res) => {
    const requestId = Number(req.params.id);
    if (!Number.isFinite(requestId)) {
        return res.status(400).json({ error: "Invalid request" });
    }

    const request = await get("SELECT * FROM friend_requests WHERE id = ? LIMIT 1", [requestId]);
    if (!request) {
        return res.status(404).json({ error: "Friend request not found" });
    }
    if (request.recipient_user_id !== req.user.id) {
        return res.status(403).json({ error: "Forbidden" });
    }

    await createFriendship(request.requester_user_id, request.recipient_user_id);
    await run("DELETE FROM friend_requests WHERE id = ?", [requestId]);
    broadcastFriendChanges(request.requester_user_id, request.recipient_user_id);
    return res.json({ ok: true });
});

app.post("/api/friends/requests/:id/reject", requireAuth, async (req, res) => {
    const requestId = Number(req.params.id);
    if (!Number.isFinite(requestId)) {
        return res.status(400).json({ error: "Invalid request" });
    }

    const request = await get("SELECT * FROM friend_requests WHERE id = ? LIMIT 1", [requestId]);
    if (!request) {
        return res.status(404).json({ error: "Friend request not found" });
    }
    if (request.recipient_user_id !== req.user.id) {
        return res.status(403).json({ error: "Forbidden" });
    }

    const deleted = await run("DELETE FROM friend_requests WHERE id = ?", [requestId]);
    if (deleted.changes > 0) {
        broadcastFriendChanges(request.requester_user_id, request.recipient_user_id);
    }
    return res.json({ ok: true });
});

app.get("/api/group-layout-templates", requireAuth, async (req, res) => {
    const rows = await all(
        `SELECT id, name, layout_json, gradient_mode, gradient_start, gradient_end, created_at, created_by_user_id
         FROM group_layout_templates
         ORDER BY created_at DESC, id DESC`
    );
    return res.json({ templates: rows.map(toGroupLayoutTemplate) });
});

app.post("/api/group-layout-templates", requireAuth, async (req, res) => {
    if (!isTemplateDeveloper(req.user)) {
        return res.status(403).json({ error: "Forbidden" });
    }

    const rawName = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const rawLayoutJson = typeof req.body?.layout_json === "string" ? req.body.layout_json.trim() : "";
    const rawGradientMode = typeof req.body?.gradient_mode === "string" ? req.body.gradient_mode.trim() : "gradient";
    const rawGradientStart = typeof req.body?.gradient_start === "string" ? req.body.gradient_start.trim() : "#f7c29a";
    const rawGradientEnd = typeof req.body?.gradient_end === "string" ? req.body.gradient_end.trim() : "#d87a52";

    if (!rawName || rawName.length > 64) {
        return res.status(400).json({ error: "Template name must be 1-64 characters." });
    }
    if (!rawLayoutJson) {
        return res.status(400).json({ error: "Template layout is required." });
    }

    let parsedLayout = null;
    try {
        parsedLayout = JSON.parse(rawLayoutJson);
    } catch (error) {
        return res.status(400).json({ error: "Template layout must be valid JSON." });
    }

    const gradientMode = rawGradientMode === "solid" ? "solid" : "gradient";
    const gradientStart = rawGradientStart || "#f7c29a";
    const gradientEnd = rawGradientEnd || gradientStart;
    const layoutJson = JSON.stringify(parsedLayout);
    const now = Date.now();
    const insertResult = await run(
        "INSERT INTO group_layout_templates (name, layout_json, gradient_mode, gradient_start, gradient_end, created_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [rawName, layoutJson, gradientMode, gradientStart, gradientEnd, req.user.id, now]
    );
    const template = await get(
        "SELECT id, name, layout_json, gradient_mode, gradient_start, gradient_end, created_at, created_by_user_id FROM group_layout_templates WHERE id = ?",
        [insertResult.lastID]
    );
    return res.status(201).json({ template: toGroupLayoutTemplate(template) });
});

app.get("/api/groups", requireAuth, async (req, res) => {
    const rows = await all(
        `SELECT g.id, g.name, g.invite_code, g.description, g.created_at, g.owner_user_id, g.banner_url, g.icon_url,
                g.layout_json, g.gradient_mode, g.gradient_start, g.gradient_end, g.chat_background,
                c.id AS channel_id,
                COUNT(m.user_id) AS member_count, ${roleGrantsSql("groups", "g.id", "gm.user_id")} AS grants
         FROM groups g
         JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = ?
         LEFT JOIN group_members m ON m.group_id = g.id
         LEFT JOIN channels c ON c.type = 'group' AND c.group_id = g.id
         GROUP BY g.id, c.id
         ORDER BY g.created_at DESC`,
        [req.user.id]
    );
    const groups = [];
    for (const row of rows) {
        const permissions = effectivePermissions("groups", row.owner_user_id === req.user.id, row.grants);
        let inviteCode = permissions.invite ? row.invite_code : null;
        if (permissions.invite && !inviteCode) {
            inviteCode = await ensureGroupInviteCode(row.id);
        }
        let channelId = row.channel_id;
        if (!channelId) {
            const channelResult = await run(
                "INSERT INTO channels (type, group_id, created_at) VALUES (?, ?, ?)",
                ["group", row.id, Date.now()]
            );
            channelId = channelResult.lastID;
        }
        groups.push({
            id: row.id,
            name: row.name,
            invite_code: inviteCode,
            permissions,
            description: row.description || "",
            created_at: row.created_at,
            is_owner: row.owner_user_id === req.user.id,
            banner_url: row.banner_url || "",
            icon_url: row.icon_url || "",
            layout_json: row.layout_json || "",
            chat_background: readGroupChatBackground(row.chat_background),
            gradient_mode: row.gradient_mode || "",
            gradient_start: row.gradient_start || "",
            gradient_end: row.gradient_end || "",
            channel_id: channelId,
            member_count: row.member_count || 0
        });
    }
    return res.json({ groups });
});

app.post("/api/groups", requireAuth, async (req, res) => {
    const rawName = req.body?.name;
    if (typeof rawName !== "string") {
        return res.status(400).json({ error: "Invalid group name" });
    }
    const name = rawName.trim();
    if (!name || name.length > 48) {
        return res.status(400).json({ error: "Group name must be 1-48 characters" });
    }

    const createdAt = Date.now();
    let created;
    try {
        created = await createGroupForUser({ name, userId: req.user.id, createdAt });
    } catch (error) {
        if (isGroupLimitError(error)) return sendGroupLimitError(res);
        throw error;
    }
    return res.json({
        group: {
            id: created.groupId,
            name,
            invite_code: created.inviteCode,
            permissions: effectivePermissions("groups", true),
            description: "",
            created_at: createdAt,
            is_owner: true,
            banner_url: "",
            icon_url: "",
            layout_json: "",
            chat_background: null,
            gradient_mode: "",
            gradient_start: "",
            gradient_end: "",
            channel_id: created.channelId,
            member_count: 1
        }
    });
});

app.post("/api/groups/join", requireAuth, async (req, res) => {
    const rawCode = req.body?.invite_code;
    if (typeof rawCode !== "string") {
        return res.status(400).json({ error: "Invalid invite code" });
    }
    const inviteCode = normalizeGroupInvite(rawCode.trim());
    if (!inviteCode) {
        return res.status(400).json({ error: "Invite code required" });
    }

    const group = await get(
        `SELECT id, name, invite_code, description, created_at, owner_user_id, banner_url, icon_url,
                layout_json, gradient_mode, gradient_start, gradient_end, chat_background
         FROM groups WHERE invite_code = ?`,
        [inviteCode]
    );
    if (!group) {
        return res.status(404).json({ error: "Invite not found" });
    }

    try {
        const membership = await run(
            `INSERT INTO group_members (group_id, user_id, created_at)
             SELECT ?, ?, ?
             WHERE (SELECT COUNT(*) FROM group_members WHERE group_id = ?) < ?
             ON CONFLICT(group_id, user_id) DO NOTHING`,
            [group.id, req.user.id, Date.now(), group.id, MAX_GROUP_MEMBERS]
        );
        if (!membership.changes) {
            const existing = await get(
                "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?",
                [group.id, req.user.id]
            );
            if (!existing) return res.status(400).json({ error: "Group is full" });
        }
    } catch (error) {
        if (isGroupLimitError(error)) return sendGroupLimitError(res);
        throw error;
    }

    const memberCountRow = await get("SELECT COUNT(*) AS total FROM group_members WHERE group_id = ?", [group.id]);

    let channel = await get(
        "SELECT id FROM channels WHERE type = 'group' AND group_id = ?",
        [group.id]
    );
    if (!channel) {
        const channelResult = await run(
            "INSERT INTO channels (type, group_id, created_at) VALUES (?, ?, ?)",
            ["group", group.id, Date.now()]
        );
        channel = { id: channelResult.lastID };
    }

    const permissions = await permissionsFor("groups", group.id, req.user.id);
    return res.json({
        group: {
            id: group.id,
            name: group.name,
            permissions,
            invite_code: permissions.invite ? group.invite_code : null,
            description: group.description || "",
            created_at: group.created_at,
            is_owner: group.owner_user_id === req.user.id,
            banner_url: group.banner_url || "",
            icon_url: group.icon_url || "",
            layout_json: group.layout_json || "",
            chat_background: readGroupChatBackground(group.chat_background),
            gradient_mode: group.gradient_mode || "",
            gradient_start: group.gradient_start || "",
            gradient_end: group.gradient_end || "",
            channel_id: channel.id,
            member_count: memberCountRow.total
        }
    });
});

app.patch("/api/groups/:id", requireAuth, async (req, res) => {
    const groupId = Number(req.params.id);
    if (!Number.isFinite(groupId)) {
        return res.status(400).json({ error: "Invalid group" });
    }
    const owner = await get(
        "SELECT 1 FROM groups WHERE id = ? AND owner_user_id = ?",
        [groupId, req.user.id]
    );
    if (!owner) {
        return res.status(403).json({ error: "Only the group owner can manage its settings." });
    }

    const rawName = req.body?.name;
    const rawDescription = req.body?.description;
    const rawBanner = req.body?.banner_url;
    const rawIcon = req.body?.icon_url;
    const rawLayout = req.body?.layout_json;
    const rawGradientMode = req.body?.gradient_mode;
    const rawGradientStart = req.body?.gradient_start;
    const rawGradientEnd = req.body?.gradient_end;
    const rawChatBackground = req.body?.chat_background;
    const updates = [];
    const params = [];

    if (typeof rawName === "string") {
        const name = rawName.trim();
        if (!name || name.length > 48) {
            return res.status(400).json({ error: "Group name must be 1-48 characters" });
        }
        updates.push("name = ?");
        params.push(name);
    }

    if (typeof rawDescription === "string") {
        const description = rawDescription.trim();
        if (description.length > 240) {
            return res.status(400).json({ error: "Group description must be 0-240 characters" });
        }
        updates.push("description = ?");
        params.push(description);
    }

    for (const [field, media] of [["banner_url", rawBanner], ["icon_url", rawIcon]]) {
        if (typeof media !== "string") continue;
        const value = media.trim();
        if (value && !readInlineImage(value)) {
            return res.status(400).json({ error: "Use a PNG, JPEG, GIF or WebP image up to 4 MB after cropping." });
        }
        updates.push(field + " = ?");
        params.push(value);
    }

    if (typeof rawLayout === "string") {
        updates.push("layout_json = ?");
        params.push(rawLayout.trim());
    }

    if (typeof rawGradientMode === "string") {
        updates.push("gradient_mode = ?");
        params.push(rawGradientMode.trim());
    }

    if (typeof rawGradientStart === "string") {
        updates.push("gradient_start = ?");
        params.push(rawGradientStart.trim());
    }

    if (typeof rawGradientEnd === "string") {
        updates.push("gradient_end = ?");
        params.push(rawGradientEnd.trim());
    }

    if (rawChatBackground !== undefined) {
        const background = validateGroupChatBackground(rawChatBackground);
        if (background === undefined) return res.status(400).json({ error: "Choose a valid background style and colors." });
        updates.push("chat_background = ?");
        params.push(background === null ? null : JSON.stringify(background));
    }

    if (!updates.length) {
        return res.status(400).json({ error: "No updates provided" });
    }

    params.push(groupId, req.user.id);
    const updated = await run(`UPDATE groups SET ${updates.join(", ")} WHERE id = ? AND owner_user_id = ?`, params);
    if (!updated.changes) {
        return res.status(403).json({ error: "Only the group owner can manage its settings." });
    }

    const row = await get(
        `SELECT g.id, g.name, g.invite_code, g.description, g.created_at, g.banner_url, g.icon_url,
                g.layout_json, g.gradient_mode, g.gradient_start, g.gradient_end, g.chat_background,
                c.id AS channel_id,
                COUNT(m.user_id) AS member_count
         FROM groups g
         LEFT JOIN group_members m ON m.group_id = g.id
         LEFT JOIN channels c ON c.type = 'group' AND c.group_id = g.id
         WHERE g.id = ?
         GROUP BY g.id, c.id`,
        [groupId]
    );

    if (!row) {
        return res.status(404).json({ error: "Group not found" });
    }

    return res.json({
        group: {
            id: row.id,
            name: row.name,
            invite_code: row.invite_code,
            description: row.description || "",
            created_at: row.created_at,
            is_owner: true,
            banner_url: row.banner_url || "",
            icon_url: row.icon_url || "",
            layout_json: row.layout_json || "",
            chat_background: readGroupChatBackground(row.chat_background),
            gradient_mode: row.gradient_mode || "",
            gradient_start: row.gradient_start || "",
            gradient_end: row.gradient_end || "",
            channel_id: row.channel_id,
            member_count: row.member_count || 0
        }
    });
});

app.get("/api/groups/:id/members", requireAuth, async (req, res) => {
    const groupId = Number(req.params.id);
    if (!Number.isFinite(groupId)) {
        return res.status(400).json({ error: "Invalid group" });
    }
    const member = await get(
        "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?",
        [groupId, req.user.id]
    );
    if (!member) {
        return res.status(403).json({ error: "Forbidden" });
    }

    const rows = await all(
        `SELECT u.id,
                COALESCE(NULLIF(u.public_username, ''), u.username) AS public_username,
                COALESCE(NULLIF(u.display_name, ''), NULLIF(u.public_username, ''), u.username) AS display_name,
                u.discriminator,
                u.status_text,
                u.message_surface_pattern,
                u.message_surface_color,
                u.message_surface_color_2,
                u.message_surface_color_3,
                u.message_surface_color_4,
                u.message_surface_color_5,
                u.profile_surfaces,
                ${displayRoleSql("groups", "gm.group_id", "u.id")} AS display_role,
                avatar.revision AS avatar_revision,
                avatar.content_type AS avatar_type,
                avatar.crop_json AS avatar_crop_json,
                banner.revision AS banner_revision,
                banner.content_type AS banner_type,
                banner.crop_json AS banner_crop_json
         FROM group_members gm
         JOIN users u ON u.id = gm.user_id
         LEFT JOIN user_profile_images avatar ON avatar.user_id = u.id AND avatar.kind = 'avatar'
         LEFT JOIN user_profile_images banner ON banner.user_id = u.id AND banner.kind = 'banner'
         WHERE gm.group_id = ?
         ORDER BY display_name COLLATE NOCASE ASC`,
        [groupId]
    );
    const members = rows.map((row) => ({
        id: row.id,
        username: row.display_name,
        public_username: row.public_username,
        display_name: row.display_name,
        display_role: JSON.parse(row.display_role),
        discriminator: row.discriminator,
        status_text: row.status_text || "",
        profile_surfaces: readProfileSurfaces(row.profile_surfaces, { peer: true }),
        ...getMessageSurfaceSettings(row),
        media: {
            avatar: peerProfileImage(row.id, "avatar", {
                revision: row.avatar_revision, content_type: row.avatar_type, crop_json: row.avatar_crop_json
            }),
            banner: peerProfileImage(row.id, "banner", {
                revision: row.banner_revision, content_type: row.banner_type, crop_json: row.banner_crop_json
            })
        },
        is_online: row.id === req.user.id || isUserOnline(row.id)
    }));

    return res.json({ members });
});

app.get("/api/channels/dm", requireAuth, async (req, res) => {
    const rows = await all(`
        SELECT channel.id AS channel_id, user.id, user.username, user.public_username, user.display_name,
               user.discriminator, user.status_text, user.profile_surfaces, avatar.revision, avatar.content_type, avatar.crop_json,
               viewer.sidebar_state, EXISTS (SELECT 1 FROM messages WHERE channel_id = channel.id) AS has_history
        FROM dm_participants viewer
        JOIN channels channel ON channel.id = viewer.channel_id AND channel.type = 'dm'
        JOIN dm_participants peer ON peer.channel_id = channel.id AND peer.user_id != viewer.user_id
        JOIN users user ON user.id = peer.user_id
        LEFT JOIN user_profile_images avatar ON avatar.user_id = user.id AND avatar.kind = 'avatar'
        WHERE viewer.user_id = ?
        ORDER BY channel.id`, [req.user.id]);
    const seen = new Set();
    const conversations = rows.filter((row) => {
        if (seen.has(row.id)) return false;
        seen.add(row.id);
        return row.sidebar_state === "open" || (row.sidebar_state === null && row.has_history);
    }).map((row) => ({
        channel_id: row.channel_id,
        ...toPublicIdentity(row),
        profile_surfaces: readProfileSurfaces(row.profile_surfaces, { peer: true }),
        avatar: peerProfileImage(row.id, "avatar", row)
    }));
    return res.set("Cache-Control", "private, no-store").json({ conversations });
});

app.post("/api/channels/dm", requireAuth, async (req, res) => {
    const userId = req.body?.user_id;
    let otherUser = null;
    if (userId !== undefined) {
        if (!Number.isSafeInteger(userId) || userId < 1) {
            return res.status(400).json({ error: "Invalid user" });
        }
        if (userId === req.user.id) {
            return res.status(400).json({ error: "Cannot DM yourself" });
        }
        const access = await getPeerProfileAccess(req.user.id, userId, req.body?.channel_id);
        if (!access) return res.status(403).json({ error: "You cannot start a conversation with this user." });
        otherUser = await getUserById(userId);
    } else {
        const rawUsername = req.body?.username;
        const rawDiscriminator = req.body?.discriminator || "";
        if (typeof rawUsername !== "string") {
            return res.status(400).json({ error: "Invalid username" });
        }
        const { username, discriminator } = parseUserHandle(rawUsername, rawDiscriminator);
        if (!isValidUsername(username) || (discriminator && !isValidDiscriminator(discriminator))) {
            return res.status(400).json({ error: "Invalid username" });
        }
        const ownUsername = req.user.public_username || req.user.username;
        if (normalizeUsername(username) === normalizeUsername(ownUsername) &&
            (!discriminator || discriminator === req.user.discriminator)) {
            return res.status(400).json({ error: "Cannot DM yourself" });
        }
        if (discriminator) {
            otherUser = await getUserByHandle(username, discriminator);
        } else {
            const matches = await getUsersByPublicUsername(username);
            if (matches.length > 1) {
                return res.status(409).json({ error: "Multiple users share that username. Add a discriminator." });
            }
            otherUser = matches[0] || null;
        }
    }
    if (!otherUser) {
        return res.status(404).json({ error: "User not found" });
    }
    const otherIdentity = {
        ...toPublicIdentity(otherUser),
        profile_surfaces: readProfileSurfaces(otherUser.profile_surfaces, { peer: true }),
        media: await getPeerProfileMedia(otherUser.id)
    };
    const { channelId, changed } = await openDmChannel(req.user.id, otherUser.id);
    if (changed) broadcastToUser(req.user.id, { type: "dm_list_changed" });
    return res.json({
        channel: { id: channelId, type: "dm" },
        other_user: otherIdentity
    });
});

app.delete("/api/channels/dm/:id/sidebar", requireAuth, async (req, res) => {
    const channelId = Number(req.params.id);
    if (!Number.isSafeInteger(channelId) || channelId < 1) {
        return res.status(400).json({ error: "Invalid channel" });
    }
    const participant = await get(`
        SELECT dm_participants.id FROM dm_participants
        JOIN channels ON channels.id = dm_participants.channel_id AND channels.type = 'dm'
        WHERE channel_id = ? AND user_id = ?`, [channelId, req.user.id]);
    if (!participant) return res.status(404).json({ error: "Conversation not found" });
    const { changes } = await run(
        "UPDATE dm_participants SET sidebar_state = 'closed' WHERE id = ? AND sidebar_state IS NOT 'closed'",
        [participant.id]
    );
    if (changes) broadcastToUser(req.user.id, { type: "dm_list_changed" });
    return res.json({ ok: true });
});

const MAX_REPLIES = 4;
const isReplyId = (id) => Number.isSafeInteger(id) && id > 0;
const isReplyIdList = (ids) => Array.isArray(ids) && ids.length <= MAX_REPLIES &&
    ids.every(isReplyId) && new Set(ids).size === ids.length;

const readReplyIds = (body) => {
    const ids = body?.reply_to_ids;
    if (ids !== undefined) return isReplyIdList(ids) ? ids : null;
    const id = body?.reply_to_id;
    if (id == null) return [];
    return isReplyId(id) ? [id] : null;
};

const readStoredReplyIds = (storedIds, legacyId) => {
    try {
        const ids = storedIds ? JSON.parse(storedIds) : null;
        if (isReplyIdList(ids)) return ids;
    } catch {
        // A malformed list can still use its original single reply target.
    }
    return isReplyId(legacyId) ? [legacyId] : [];
};

const codeBlockWidths = new Set([25, 50, 75, 100]);
const codeBlockPositions = new Set(["left", "center", "right"]);
const codeBlockLanguages = new Set(["text", "html", "css", "javascript", "python"]);

const matchesCaptionLengths = (caption, lengths, { width, position }) => {
    if (!Array.isArray(lengths) || lengths.length !== 4 ||
        lengths.some((length) => !Number.isSafeInteger(length) || length < 0)) return false;

    const [, leftLength, rightLength] = lengths;
    const allowsLeft = width < 100 && position !== "left";
    const allowsRight = width < 100 && (position === "left" || position === "center");
    if ((leftLength > 0 && !allowsLeft) || (rightLength > 0 && !allowsRight)) return false;

    let offset = 0;
    for (const length of lengths) {
        if (length === 0) continue;
        if (offset > 0) {
            if (caption[offset] !== "\n") return false;
            offset++;
        }
        const part = caption.slice(offset, offset + length);
        if (part.length !== length || part.trim() !== part) return false;
        offset += length;
    }
    return offset === caption.length;
};

const readCodeBlock = (value, caption, { tolerateInvalidMetadata = false } = {}) => {
    if (value == null) return null;
    if (typeof value.text !== "string" || !codeBlockWidths.has(value.width)) return undefined;
    if (value.position !== undefined && !codeBlockPositions.has(value.position)) return undefined;
    const text = value.text.replace(/\r\n?/g, "\n");
    if (!text.trim() || text.length > 8000) return undefined;
    const block = { text, width: value.width };
    if (value.position !== undefined) block.position = value.position;
    if (value.language !== undefined) {
        if (codeBlockLanguages.has(value.language)) block.language = value.language;
        else if (!tolerateInvalidMetadata) return undefined;
    }
    if (value.caption_lengths !== undefined) {
        if (matchesCaptionLengths(caption, value.caption_lengths, block)) {
            block.caption_lengths = value.caption_lengths;
        } else if (!tolerateInvalidMetadata) {
            return undefined;
        }
    }
    return block;
};

const readStoredCodeBlock = (storedCode, caption) => {
    try {
        return storedCode ? readCodeBlock(JSON.parse(storedCode), caption, { tolerateInvalidMetadata: true }) || null : null;
    } catch {
        // A corrupt attachment cannot interfere with the rest of the conversation.
        return null;
    }
};

app.get("/api/servers/:id/rule-attachments", requireAuth, async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const serverId = Number(req.params.id);
    if (!Number.isSafeInteger(serverId) || serverId < 1 || String(serverId) !== req.params.id) {
        return res.status(404).json({ error: "Server not found." });
    }
    const server = await get(`
        SELECT s.owner_user_id FROM servers s
        JOIN server_members sm ON sm.server_id = s.id
        WHERE s.id = ? AND sm.user_id = ?
    `, [serverId, req.user.id]);
    if (!server) return res.status(404).json({ error: "Server not found." });
    if (server.owner_user_id !== req.user.id) {
        return res.status(403).json({ error: "Only the server owner can import code into rules." });
    }

    const { before } = req.query;
    if (before !== undefined && (typeof before !== "string" || !/^[1-9]\d*$/.test(before) || !Number.isSafeInteger(Number(before)))) {
        return res.status(400).json({ error: "Invalid page cursor." });
    }
    const pageSize = 12;
    const rows = await all(`
        SELECT m.id, sc.name AS channel_name, m.created_at, m.code_block,
               COALESCE(NULLIF(u.public_username, ''), u.username) AS username
        FROM server_channels sc
        JOIN channels c ON c.server_channel_id = sc.id AND c.type = 'server'
        JOIN messages m ON m.channel_id = c.id
        JOIN users u ON u.id = m.user_id
        WHERE sc.server_id = ? AND m.code_block IS NOT NULL AND m.id < ?
        ORDER BY m.id DESC LIMIT ?
    `, [serverId, Number(before ?? Number.MAX_SAFE_INTEGER), pageSize + 1]);
    const attachments = [];
    for (const { code_block, ...source } of rows.slice(0, pageSize)) {
        // Rule imports need the code alone. Leave captions and side notes in chat.
        const block = readStoredCodeBlock(code_block, "");
        if (block) attachments.push({ ...source, language: block.language ?? "text", text: block.text });
    }
    // Advance past damaged attachments as well as the ones we could display.
    return res.json({ attachments, next_cursor: rows.length > pageSize ? rows[pageSize - 1].id : null });
});

const editCodeBlockCaptions = (storedCode, oldCaption, caption, captionLengths) => {
    const block = readStoredCodeBlock(storedCode, oldCaption);
    const lengths = captionLengths === undefined ? block?.caption_lengths : captionLengths;
    if (lengths === undefined) return { codeBlock: block, storedCodeBlock: storedCode };
    if (!block || !matchesCaptionLengths(caption, lengths, block)) return null;
    const codeBlock = { ...block, caption_lengths: lengths };
    return { codeBlock, storedCodeBlock: JSON.stringify(codeBlock) };
};

const serializeChatEntry = ({ reply_to_id, reply_to_ids, code_block, updated_at, ...message }, replyIds, originals) => {
    const codeBlock = readStoredCodeBlock(code_block, message.body ?? message.text ?? "");
    const replies = replyIds.map((id) => originals.get(id) || null);
    return {
        ...message,
        ...(updated_at != null && { updated_at }),
        code_block: codeBlock,
        reply_to_id: replyIds[0] ?? null,
        reply_to: replies[0] ?? null,
        reply_to_ids: replyIds,
        replies
    };
};

const serializeChatEntries = async (entries, loadOriginals) => {
    const replyIds = entries.map((entry) => readStoredReplyIds(entry.reply_to_ids, entry.reply_to_id));
    const targetIds = [...new Set(replyIds.flat())];
    const targets = targetIds.length ? await loadOriginals(JSON.stringify(targetIds)) : [];
    const originals = new Map(
        targets.filter((target) => target.body != null).map((target) =>
            [target.id, { body: target.body, author: target.author || "" }]
        )
    );
    return entries.map((entry, index) => serializeChatEntry(entry, replyIds[index], originals));
};

const loadChannelReplyTargets = (channelId, targetIds) => all(
    `SELECT m.id,
            SUBSTR(COALESCE(NULLIF(m.body, ''), CASE WHEN m.code_block IS NOT NULL THEN 'Code block' END), 1, 160) AS body,
            COALESCE(NULLIF(u.display_name, ''), NULLIF(u.public_username, ''), u.username) AS author
     FROM messages m JOIN users u ON u.id = m.user_id
     WHERE m.channel_id = ? AND m.id IN (SELECT value FROM json_each(?))`,
    [channelId, targetIds]
);

const loadNoteReplyTargets = (userId, targetIds) => all(
    `SELECT id,
            SUBSTR(COALESCE(NULLIF(text, ''), CASE WHEN code_block IS NOT NULL THEN 'Code block' END), 1, 160) AS body
     FROM notes_messages WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))`,
    [userId, targetIds]
);

app.get("/api/channels/:id/messages", requireAuth, async (req, res) => {
    const channelId = Number(req.params.id);
    if (!Number.isFinite(channelId)) {
        return res.status(400).json({ error: "Invalid channel" });
    }
    const permissions = await permissionsForChannel(channelId, req.user.id);
    if (!permissions.read_messages) {
        return res.status(403).json({ error: "You don't have permission to read this conversation.", permissions });
    }

    const limitParam = Number(req.query?.limit || 50);
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.trunc(limitParam), 1), 100) : 50;
    const messages = await all(
        `SELECT m.id, m.channel_id, m.user_id, m.body, m.created_at, m.updated_at, m.reply_to_id, m.reply_to_ids, m.code_block,
                COALESCE(NULLIF(u.public_username, ''), u.username) AS public_username,
                COALESCE(NULLIF(u.display_name, ''), NULLIF(u.public_username, ''), u.username) AS display_name,
                u.discriminator,
                u.message_surface_pattern,
                u.message_surface_color,
                u.message_surface_color_2,
                u.message_surface_color_3,
                u.message_surface_color_4,
                u.message_surface_color_5,
                avatar.revision AS avatar_revision,
                avatar.content_type AS avatar_type,
                avatar.crop_json AS avatar_crop_json
         FROM messages m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN user_profile_images avatar ON avatar.user_id = m.user_id AND avatar.kind = 'avatar'
         WHERE m.channel_id = ?
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT ?`,
        [channelId, limit + 1]
    );

    const hasOlder = messages.length > limit;
    if (hasOlder) messages.pop();
    const entries = await serializeChatEntries(messages.reverse(), (ids) => loadChannelReplyTargets(channelId, ids));
    await resolveMentions(channelId, entries);
    return res.json({
        permissions,
        has_older: hasOlder,
        messages: entries.map(({ avatar_revision, avatar_type, avatar_crop_json, ...message }) => ({
            ...message,
            username: message.display_name,
            public_username: message.public_username,
            display_name: message.display_name,
            avatar: chatAvatar(channelId, message.user_id, {
                revision: avatar_revision, content_type: avatar_type, crop_json: avatar_crop_json
            }),
            ...getMessageSurfaceSettings(message)
        }))
    });
});

const missingPermission = (permissions, required) => {
    if (permissions.timeout_until && (required.includes("send_messages") || required.includes("edit_own"))) {
        return "You can’t send or edit messages while timed out in this server.";
    }
    const key = required.find((key) => !permissions[key]);
    if (!key) return null;
    const actions = {
        read_messages: "read this conversation", send_messages: "send messages", reply: "reply to messages",
        attach_code: "attach code blocks", edit_own: "edit your messages", delete_own: "delete your messages"
    };
    if (key === "ping") return "Your roles allow silent mentions only. Use <!@userID> instead.";
    return `You don't have permission to ${actions[key]} here.`;
};

app.post("/api/channels/:id/messages", requireAuth, async (req, res) => {
    const channelId = Number(req.params.id);
    if (!Number.isFinite(channelId)) {
        return res.status(400).json({ error: "Invalid channel" });
    }
    const rawBody = req.body?.body ?? "";
    if (typeof rawBody !== "string") {
        return res.status(400).json({ error: "Invalid message" });
    }
    const body = rawBody.trim();
    const codeBlock = readCodeBlock(req.body?.code_block, body);
    if (codeBlock === undefined) {
        return res.status(400).json({ error: "Use a supported code block width, position, language, and caption layout with 1–8000 characters of code." });
    }
    if (!body && !codeBlock) {
        return res.status(400).json({ error: "Message cannot be empty" });
    }
    if (body.length > 1000) {
        return res.status(400).json({ error: "Message must be 1000 characters or less" });
    }

    const replyIds = readReplyIds(req.body);
    if (!replyIds) return res.status(400).json({ error: "Provide up to four unique reply targets." });
    const createdAt = Date.now();
    const storedCodeBlock = codeBlock ? JSON.stringify(codeBlock) : null;
    const replyTargets = JSON.stringify(replyIds);
    const storedReplyIds = replyIds.length > 1 ? replyTargets : null;
    const required = ["read_messages", "send_messages"];
    if (replyIds.length) required.push("reply");
    if (codeBlock) required.push("attach_code");
    if (containsPing(body, codeBlock)) required.push("ping");
    const result = await run(
        `INSERT INTO messages (channel_id, user_id, body, created_at, reply_to_id, reply_to_ids, code_block)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
         WHERE ${channelPermissionSql(required)}
           AND (SELECT COUNT(*) FROM messages WHERE channel_id = ?1 AND id IN (SELECT value FROM json_each(?8))) = ?9`,
        [channelId, req.user.id, body, createdAt, replyIds[0] ?? null, storedReplyIds, storedCodeBlock,
            replyTargets, replyIds.length]
    );
    if (!result.changes) {
        const error = missingPermission(await permissionsForChannel(channelId, req.user.id), required);
        if (error) return res.status(403).json({ error });
        return res.status(404).json({ error: "The original message is unavailable." });
    }

    const avatar = await get(
        "SELECT revision, content_type, crop_json FROM user_profile_images WHERE user_id = ? AND kind = 'avatar'",
        [req.user.id]
    );
    const [message] = await serializeChatEntries([{
        id: result.lastID,
        channel_id: channelId,
        user_id: req.user.id,
        username: req.user.display_name || req.user.public_username || req.user.username,
        public_username: req.user.public_username || req.user.username,
        display_name: req.user.display_name || req.user.public_username || req.user.username,
        discriminator: req.user.discriminator,
        avatar: chatAvatar(channelId, req.user.id, avatar),
        ...getMessageSurfaceSettings(req.user),
        reply_to_id: replyIds[0] ?? null,
        reply_to_ids: storedReplyIds,
        code_block: storedCodeBlock,
        body,
        created_at: createdAt
    }], (ids) => loadChannelReplyTargets(channelId, ids));
    await resolveMentions(channelId, [message]);

    const opened = await all(`
        UPDATE dm_participants SET sidebar_state = 'open'
        WHERE channel_id = ? AND user_id != ? AND sidebar_state IS NULL
        RETURNING user_id`, [channelId, req.user.id]);
    await broadcastToRoom(channelId, { type: "message", message });
    for (const participant of opened) broadcastToUser(participant.user_id, { type: "dm_list_changed" });
    return res.json({ message });
});

app.patch("/api/channels/:id/messages/:messageId", requireAuth, async (req, res) => {
    const channelId = Number(req.params.id);
    const messageId = Number(req.params.messageId);
    if (!Number.isSafeInteger(channelId) || channelId <= 0 || !Number.isSafeInteger(messageId) || messageId <= 0) {
        return res.status(400).json({ error: "Invalid channel or message" });
    }
    const required = ["read_messages", "edit_own"];
    const error = missingPermission(await permissionsForChannel(channelId, req.user.id), required);
    if (error) return res.status(403).json({ error });
    if (typeof req.body?.body !== "string") {
        return res.status(400).json({ error: "Invalid message" });
    }
    const body = req.body.body.trim();
    if (body.length > 1000) return res.status(400).json({ error: "Message must be 1000 characters or less" });

    const saved = await get(
        "SELECT body, code_block, updated_at FROM messages WHERE id = ? AND channel_id = ? AND user_id = ?",
        [messageId, channelId, req.user.id]
    );
    if (!saved) return res.status(404).json({ error: "Message not found" });
    const attachment = editCodeBlockCaptions(saved.code_block, saved.body, body, req.body.caption_lengths);
    if (!attachment) return res.status(400).json({ error: "Invalid code block caption layout" });
    if (!body && !attachment.codeBlock) return res.status(400).json({ error: "Message cannot be empty" });
    if (containsPing(body, attachment.codeBlock)) required.push("ping");

    const updated = await get(
        `UPDATE messages SET body = ?3, code_block = ?4, updated_at = MAX(?5, COALESCE(updated_at, 0) + 1)
         WHERE id = ?6 AND channel_id = ?1 AND user_id = ?2 AND updated_at IS ?7
           AND ${channelPermissionSql(required)}
         RETURNING updated_at`,
        [channelId, req.user.id, body, attachment.storedCodeBlock, Date.now(), messageId, saved.updated_at]
    );
    if (!updated) {
        const error = missingPermission(await permissionsForChannel(channelId, req.user.id), required);
        if (error) return res.status(403).json({ error });
        return res.status(409).json({ error: "This message changed while you were editing it." });
    }

    const message = { id: messageId, channel_id: channelId, body, code_block: attachment.codeBlock, updated_at: updated.updated_at };
    if (saved.body?.includes("@")) message.mentions = [];
    await resolveMentions(channelId, [message]);
    await broadcastToRoom(channelId, { type: "message_edited", message });
    return res.json({ message });
});

app.delete("/api/channels/:id/messages/:messageId", requireAuth, async (req, res) => {
    const channelId = Number(req.params.id);
    const messageId = Number(req.params.messageId);
    if (!Number.isSafeInteger(channelId) || channelId <= 0 || !Number.isSafeInteger(messageId) || messageId <= 0) {
        return res.status(400).json({ error: "Invalid channel or message" });
    }
    const required = ["read_messages", "delete_own"];
    const { changes } = await run(
        `DELETE FROM messages WHERE id = ?3 AND channel_id = ?1 AND user_id = ?2
           AND ${channelPermissionSql(required)}`,
        [channelId, req.user.id, messageId]
    );
    if (!changes) {
        const error = missingPermission(await permissionsForChannel(channelId, req.user.id), required);
        if (error) return res.status(403).json({ error });
        return res.status(404).json({ error: "Message not found" });
    }
    await broadcastToRoom(channelId, { type: "message_deleted", channelId, messageId });
    return res.json({ ok: true });
});

app.get("/api/notes", requireAuth, async (req, res) => {
    const rows = await all(
        `SELECT id, text, created_at, updated_at, reply_to_id, reply_to_ids, code_block
         FROM notes_messages WHERE user_id = ? ORDER BY created_at ASC, id ASC`,
        [req.user.id]
    );
    const notes = await serializeChatEntries(rows, (ids) => loadNoteReplyTargets(req.user.id, ids));
    return res.json({ notes });
});

app.post("/api/notes", requireAuth, async (req, res) => {
    const rawText = req.body?.text ?? "";
    if (typeof rawText !== "string") {
        return res.status(400).json({ error: "Invalid note" });
    }

    const text = rawText.trim();
    const codeBlock = readCodeBlock(req.body?.code_block, text);
    if (codeBlock === undefined) {
        return res.status(400).json({ error: "Use a supported code block width, position, language, and caption layout with 1–8000 characters of code." });
    }
    if (!text && !codeBlock) {
        return res.status(400).json({ error: "Note cannot be empty" });
    }
    if (text.length > 1000) {
        return res.status(400).json({ error: "Note must be 1000 characters or less" });
    }

    const replyIds = readReplyIds(req.body);
    if (!replyIds) return res.status(400).json({ error: "Provide up to four unique reply targets." });
    const createdAt = Date.now();
    const storedCodeBlock = codeBlock ? JSON.stringify(codeBlock) : null;
    const replyTargets = JSON.stringify(replyIds);
    const storedReplyIds = replyIds.length > 1 ? replyTargets : null;
    const result = await run(
        `INSERT INTO notes_messages (user_id, text, created_at, reply_to_id, reply_to_ids, code_block)
         SELECT ?, ?, ?, ?, ?, ?
         WHERE (SELECT COUNT(*) FROM notes_messages WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))) = ?`,
        [req.user.id, text, createdAt, replyIds[0] ?? null, storedReplyIds, storedCodeBlock,
            req.user.id, replyTargets, replyIds.length]
    );
    if (!result.changes) return res.status(404).json({ error: "The original note is unavailable." });

    const [note] = await serializeChatEntries([{
        id: result.lastID, text, created_at: createdAt, reply_to_id: replyIds[0] ?? null,
        reply_to_ids: storedReplyIds, code_block: storedCodeBlock
    }], (ids) => loadNoteReplyTargets(req.user.id, ids));
    return res.json({ ok: true, note });
});

app.patch("/api/notes/:id", requireAuth, async (req, res) => {
    const noteId = Number(req.params.id);
    if (!Number.isSafeInteger(noteId) || noteId <= 0 || typeof req.body?.text !== "string") {
        return res.status(400).json({ error: "Invalid note" });
    }
    const text = req.body.text.trim();
    if (text.length > 1000) return res.status(400).json({ error: "Note must be 1000 characters or less" });

    const saved = await get(
        "SELECT text, code_block, updated_at FROM notes_messages WHERE id = ? AND user_id = ?",
        [noteId, req.user.id]
    );
    if (!saved) return res.status(404).json({ error: "Note not found" });
    const attachment = editCodeBlockCaptions(saved.code_block, saved.text, text, req.body.caption_lengths);
    if (!attachment) return res.status(400).json({ error: "Invalid code block caption layout" });
    if (!text && !attachment.codeBlock) return res.status(400).json({ error: "Note cannot be empty" });

    const updated = await get(
        `UPDATE notes_messages SET text = ?, code_block = ?, updated_at = MAX(?, COALESCE(updated_at, 0) + 1)
         WHERE id = ? AND user_id = ? AND updated_at IS ?
         RETURNING updated_at`,
        [text, attachment.storedCodeBlock, Date.now(), noteId, req.user.id, saved.updated_at]
    );
    if (!updated) return res.status(409).json({ error: "This note changed while you were editing it." });

    const note = { id: noteId, text, code_block: attachment.codeBlock, updated_at: updated.updated_at };
    broadcastToUser(req.user.id, { type: "note_edited", note });
    return res.json({ note });
});

app.delete("/api/notes/:id", requireAuth, async (req, res) => {
    const noteId = Number(req.params.id);
    if (!Number.isSafeInteger(noteId) || noteId <= 0) {
        return res.status(400).json({ error: "Invalid note" });
    }
    const { changes } = await run(
        "DELETE FROM notes_messages WHERE id = ? AND user_id = ?",
        [noteId, req.user.id]
    );
    if (!changes) {
        return res.status(404).json({ error: "Note not found" });
    }
    broadcastToUser(req.user.id, { type: "note_deleted", noteId });
    return res.json({ ok: true });
});

app.put("/api/me/display-name", requireAuth, async (req, res) => {
    const rawDisplayName = req.body?.display_name;
    if (typeof rawDisplayName !== "string") {
        return res.status(400).json({ error: "Invalid display name" });
    }

    const displayName = rawDisplayName.trim();
    if (!displayName || displayName.length > 48) {
        return res.status(400).json({ error: "Display name must be 1-48 characters" });
    }

    const now = Date.now();
    await run("UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?", [displayName, now, req.user.id]);
    req.user.display_name = displayName;

    return res.json({ ok: true, display_name: displayName, user: toProfile(req.user) });
});

app.put("/api/me/handle", requireAuth, async (req, res) => {
    const rawUsername = req.body?.username;
    const rawDiscriminator = req.body?.discriminator;
    if (typeof rawUsername !== "string" || typeof rawDiscriminator !== "string") {
        return res.status(400).json({ error: "Invalid handle" });
    }

    const username = rawUsername.trim();
    const discriminator = normalizeDiscriminator(rawDiscriminator);
    if (!isValidUsername(username) || !isValidDiscriminator(discriminator)) {
        return res.status(400).json({ error: "Handle must use a valid username and 4-digit discriminator." });
    }

    const user = await withWriteTransaction(async (write, read) => {
        const current = await read("SELECT * FROM users WHERE id = ?", [req.user.id]);
        const publicUsername = current.public_username || current.username;
        const currentDiscriminator = current.discriminator || "0000";
        if (username === publicUsername && discriminator === currentDiscriminator) return current;

        const sameHandle = normalizeUsername(username) === normalizeUsername(publicUsername) &&
            discriminator === currentDiscriminator;
        if (!sameHandle && await getUserByHandle(username, discriminator, read)) return null;

        const internalUsername = sameHandle ? current.username : await buildInternalUsername(username, discriminator, read);
        await write(
            "UPDATE users SET username = ?, public_username = ?, discriminator = ?, updated_at = ? WHERE id = ?",
            [internalUsername, username, discriminator, Date.now(), current.id]
        );
        return { ...current, username: internalUsername, public_username: username, discriminator };
    });
    if (!user) {
        return res.status(409).json({ error: "That handle is already taken." });
    }
    return res.json({ ok: true, user: toProfile(user) });
});

app.put("/api/me/status", requireAuth, async (req, res) => {
    const rawStatus = req.body?.status_text;
    if (typeof rawStatus !== "string") {
        return res.status(400).json({ error: "Invalid status" });
    }

    const statusText = rawStatus.trim();
    if (statusText.length > 112) {
        return res.status(400).json({ error: "Status must be 112 characters or less" });
    }

    const now = Date.now();
    await run("UPDATE users SET status_text = ?, updated_at = ? WHERE id = ?", [statusText, now, req.user.id]);
    req.user.status_text = statusText;

    return res.json({ ok: true, status_text: statusText });
});

const profileImageKinds = new Set(["avatar", "banner"]);
const profileImageUrl = (kind, revision) => `/api/me/profile-images/${kind}?v=${revision}`;
const readProfileCrop = (value, kind) => {
    if (value == null) return null;
    if (typeof value !== "object" || Array.isArray(value)) return undefined;
    const { x, y, w, h, radius } = value;
    if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w < .0001 || h < .0001 ||
        w > 1 || h > 1 || x + w > 1.000001 || y + h > 1.000001) return undefined;
    const crop = { x: Math.min(x, 1 - w), y: Math.min(y, 1 - h), w, h };
    if (kind === "avatar" && radius !== undefined) {
        if (!Number.isInteger(radius) || radius < 0 || radius > 50) return undefined;
        crop.radius = radius;
    }
    return crop;
};
const parseProfileCrop = (value, kind) => {
    if (value == null) return null;
    try {
        return readProfileCrop(JSON.parse(value), kind);
    } catch {
        return undefined;
    }
};

function peerProfileImage(userId, kind, image, channelId) {
    if (!image?.revision) return null;
    const channel = channelId ? `&channel=${channelId}` : "";
    return {
        url: `/api/users/${userId}/profile-images/${kind}?v=${image.revision}${channel}`,
        revision: image.revision,
        type: image.content_type,
        crop: parseProfileCrop(image.crop_json, kind) ?? null
    };
}

async function getPeerProfileMedia(userId, channelId) {
    const rows = await all(
        "SELECT kind, revision, content_type, crop_json FROM user_profile_images WHERE user_id = ?",
        [userId]
    );
    const media = { avatar: null, banner: null };
    for (const row of rows) {
        if (profileImageKinds.has(row.kind)) media[row.kind] = peerProfileImage(userId, row.kind, row, channelId);
    }
    return media;
}

const mutualFriends = `
    WITH viewer_friends(user_id) AS (
        SELECT user_two_id FROM friends WHERE user_one_id = ?1
        UNION ALL SELECT user_one_id FROM friends WHERE user_two_id = ?1
    ), peer_friends(user_id) AS (
        SELECT user_two_id FROM friends WHERE user_one_id = ?2
        UNION ALL SELECT user_one_id FROM friends WHERE user_two_id = ?2
    )
`;

async function getPeerProfileAccess(viewerId, userId, channelId) {
    if (viewerId === userId) return {};
    const { connected } = await get(
        `${mutualFriends} SELECT EXISTS (
            SELECT 1 FROM group_members viewer
            JOIN group_members peer ON peer.group_id = viewer.group_id
            WHERE viewer.user_id = ?1 AND peer.user_id = ?2
        ) OR EXISTS (
            SELECT 1 FROM server_members viewer
            JOIN server_members peer ON peer.server_id = viewer.server_id
            WHERE viewer.user_id = ?1 AND peer.user_id = ?2
        ) OR EXISTS (
            SELECT 1 FROM dm_participants viewer
            JOIN dm_participants peer ON peer.channel_id = viewer.channel_id
            WHERE viewer.user_id = ?1 AND peer.user_id = ?2
        ) OR EXISTS (
            SELECT 1 FROM friends WHERE user_one_id = min(?1, ?2) AND user_two_id = max(?1, ?2)
        ) OR EXISTS (
            SELECT 1 FROM viewer_friends JOIN peer_friends USING (user_id)
        ) AS connected`,
        [viewerId, userId]
    );
    if (connected) return {};
    if (!Number.isSafeInteger(channelId) || channelId < 1 || !(await canReadChannel(viewerId, channelId))) return null;
    const author = await get("SELECT 1 FROM messages WHERE channel_id = ? AND user_id = ? LIMIT 1", [channelId, userId]);
    return author ? { channelId } : null;
}

app.get("/api/users/:id/connections", requireAuth, async (req, res) => {
    const userId = Number(req.params.id);
    if (!Number.isSafeInteger(userId) || userId < 1) return res.sendStatus(404);
    const viewerId = req.user.id;
    if (!(await getPeerProfileAccess(viewerId, userId, Number(req.query.channel)))) return res.sendStatus(403);
    res.set("Cache-Control", "private, no-store");
    if (userId === viewerId) return res.json({ groups: [], servers: [], friends: [] });

    const identities = [viewerId, userId];
    const [groups, servers, friends] = await Promise.all([
        all(`SELECT groups.id, groups.name FROM group_members viewer
             JOIN group_members peer ON peer.group_id = viewer.group_id
             JOIN groups ON groups.id = viewer.group_id
             WHERE viewer.user_id = ? AND peer.user_id = ?
             ORDER BY groups.name COLLATE NOCASE, groups.id`, identities),
        all(`SELECT servers.id, servers.name FROM server_members viewer
             JOIN server_members peer ON peer.server_id = viewer.server_id
             JOIN servers ON servers.id = viewer.server_id
             WHERE viewer.user_id = ? AND peer.user_id = ?
             ORDER BY servers.name COLLATE NOCASE, servers.id`, identities),
        all(`${mutualFriends}
             SELECT users.id, COALESCE(NULLIF(users.public_username, ''), users.username) AS username,
                    users.discriminator, users.display_name, users.status_text
             FROM viewer_friends JOIN peer_friends USING (user_id)
             JOIN users ON users.id = viewer_friends.user_id
             ORDER BY COALESCE(NULLIF(users.display_name, ''), username) COLLATE NOCASE, users.id`, identities)
    ]);
    return res.json({ groups, servers, friends });
});

app.get("/api/users/:id/profile-images", requireAuth, async (req, res) => {
    const userId = Number(req.params.id);
    if (!Number.isSafeInteger(userId) || userId < 1) return res.sendStatus(404);
    const access = await getPeerProfileAccess(req.user.id, userId, Number(req.query.channel));
    if (!access) return res.sendStatus(403);
    const [media, user] = await Promise.all([
        getPeerProfileMedia(userId, access.channelId),
        get("SELECT profile_surfaces FROM users WHERE id = ?", [userId])
    ]);
    return res.set("Cache-Control", "private, no-store").json({
        media,
        profile_surfaces: readProfileSurfaces(user?.profile_surfaces, { peer: true })
    });
});

app.get("/api/users/:id/profile-images/:kind", requireAuth, async (req, res) => {
    const userId = Number(req.params.id);
    const { kind } = req.params;
    const revision = req.query.v;
    if (!Number.isSafeInteger(userId) || userId < 1 || !profileImageKinds.has(kind) ||
        typeof revision !== "string" || !/^[0-9a-f-]{36}$/.test(revision)) return res.sendStatus(404);
    const access = await getPeerProfileAccess(req.user.id, userId, Number(req.query.channel));
    if (!access) {
        if (kind !== "avatar") return res.sendStatus(403);
        const viewerId = req.user.id;
        const pending = await get(
            `SELECT 1 FROM friend_requests
             WHERE (requester_user_id = ? AND recipient_user_id = ?)
                OR (requester_user_id = ? AND recipient_user_id = ?) LIMIT 1`,
            [viewerId, userId, userId, viewerId]
        );
        if (!pending) return res.sendStatus(403);
    }
    const image = await get(
        "SELECT content_type, content FROM user_profile_images WHERE user_id = ? AND kind = ? AND revision = ?",
        [userId, kind, revision]
    );
    if (!image) return res.sendStatus(404);
    return sendProfileImage(res, revision, image);
});

function sendProfileImage(res, revision, image) {
    return res.vary("Cookie")
        .set("ETag", `"${revision}"`)
        .set("X-Content-Type-Options", "nosniff")
        .type(image.content_type)
        .send(image.content);
}

function chatAvatar(channelId, userId, image) {
    if (!image?.revision) return null;
    return {
        url: `/api/channels/${channelId}/avatars/${userId}?v=${image.revision}`,
        revision: image.revision,
        type: image.content_type,
        crop: parseProfileCrop(image.crop_json, "avatar") ?? null
    };
}

app.get("/api/channels/:id/avatars/:userId", requireAuth, async (req, res) => {
    const channelId = Number(req.params.id);
    const userId = Number(req.params.userId);
    const revision = req.query.v;
    if (!Number.isSafeInteger(channelId) || channelId < 1 || !Number.isSafeInteger(userId) || userId < 1 ||
        typeof revision !== "string" || !/^[0-9a-f-]{36}$/.test(revision)) return res.sendStatus(404);
    if (!(await canReadChannel(req.user.id, channelId))) return res.sendStatus(403);

    const image = await get(
        `SELECT content_type, content FROM user_profile_images
         WHERE user_id = ? AND kind = 'avatar' AND revision = ?
             AND EXISTS (SELECT 1 FROM messages WHERE channel_id = ? AND user_id = ?)`,
        [userId, revision, channelId, userId]
    );
    if (!image) return res.sendStatus(404);
    return sendProfileImage(res, revision, image);
});

const readProfileUpload = express.raw({ type: profileImageTypes, limit: maxImageBytes });
const parseProfileUpload = (req, res, next) => {
    readProfileUpload(req, res, (error) => {
        if (error?.type === "entity.too.large") {
            return res.status(413).json({ error: "Choose an image up to 4 MB." });
        }
        return next(error);
    });
};

app.get("/api/me/profile-images", requireAuth, async (req, res) => {
    const rows = await all("SELECT kind, revision, content_type, crop_json FROM user_profile_images WHERE user_id = ?", [req.user.id]);
    const images = { avatar: "", banner: "" };
    const crops = { avatar: null, banner: null };
    const types = { avatar: "", banner: "" };
    for (const { kind, revision, content_type, crop_json } of rows) {
        images[kind] = profileImageUrl(kind, revision);
        crops[kind] = parseProfileCrop(crop_json, kind) ?? null;
        types[kind] = content_type;
    }
    res.set("Cache-Control", "private, no-store").json({ images, crops, types });
});

app.get("/api/me/profile-images/:kind", requireAuth, async (req, res) => {
    const { kind } = req.params;
    if (!profileImageKinds.has(kind)) return res.sendStatus(404);
    const row = await get(
        "SELECT content_type, content, revision FROM user_profile_images WHERE user_id = ? AND kind = ?",
        [req.user.id, kind]
    );
    if (!row || (req.query.v !== undefined && req.query.v !== row.revision)) return res.sendStatus(404);
    return res.set("Cache-Control", "private, no-store")
        .set("X-Content-Type-Options", "nosniff")
        .type(row.content_type)
        .send(row.content);
});

app.put("/api/me/profile-images/:kind", requireAuth, parseProfileUpload, async (req, res) => {
    const { kind } = req.params;
    if (!profileImageKinds.has(kind)) return res.sendStatus(404);
    const contentType = profileImageTypes.find((type) => req.is(type));
    if (!contentType || !isValidProfileImage(contentType, req.body)) {
        return res.status(400).json({ error: "Choose a valid PNG, JPEG, GIF, or WebP image." });
    }
    const crop = parseProfileCrop(req.get("x-omexi-image-crop"), kind);
    if (crop === undefined) return res.status(400).json({ error: "Choose a valid crop for this image." });
    const revision = crypto.randomUUID();
    await run(
        `INSERT INTO user_profile_images (user_id, kind, content_type, content, revision, crop_json)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, kind) DO UPDATE SET content_type = excluded.content_type,
             content = excluded.content, revision = excluded.revision, crop_json = excluded.crop_json`,
        [req.user.id, kind, contentType, req.body, revision, crop && JSON.stringify(crop)]
    );
    return res.json({ url: profileImageUrl(kind, revision), crop, type: contentType });
});

app.patch("/api/me/profile-images/:kind", requireAuth, async (req, res) => {
    const { kind } = req.params;
    if (!profileImageKinds.has(kind)) return res.sendStatus(404);
    const crop = readProfileCrop(req.body?.crop, kind);
    const previousRevision = req.body?.revision;
    if (!crop || typeof previousRevision !== "string" || !/^[0-9a-f-]{36}$/.test(previousRevision)) {
        return res.status(400).json({ error: "Choose a valid crop for this image." });
    }
    const revision = crypto.randomUUID();
    const row = await get(
        `UPDATE user_profile_images SET crop_json = ?, revision = ?
         WHERE user_id = ? AND kind = ? AND revision = ? RETURNING content_type`,
        [JSON.stringify(crop), revision, req.user.id, kind, previousRevision]
    );
    if (!row) return res.status(409).json({ error: "The saved image changed. Reopen your profile settings to crop it." });
    return res.json({ url: profileImageUrl(kind, revision), crop, type: row.content_type });
});

app.delete("/api/me/profile-images/:kind", requireAuth, async (req, res) => {
    const { kind } = req.params;
    if (!profileImageKinds.has(kind)) return res.sendStatus(404);
    await run("DELETE FROM user_profile_images WHERE user_id = ? AND kind = ?", [req.user.id, kind]);
    return res.json({ ok: true });
});

app.put("/api/me/message-surface", requireAuth, async (req, res) => {
    const rawPattern = req.body?.message_surface_pattern;
    const rawColor = req.body?.message_surface_color;
    const rawColor2 = typeof req.body?.message_surface_color_2 === "string"
        ? req.body.message_surface_color_2
        : (req.user.message_surface_color_2 || DEFAULT_MESSAGE_SURFACE_COLOR_2);
    const rawColor3 = typeof req.body?.message_surface_color_3 === "string"
        ? req.body.message_surface_color_3
        : (req.user.message_surface_color_3 || DEFAULT_MESSAGE_SURFACE_COLOR_3);
    const rawColor4 = typeof req.body?.message_surface_color_4 === "string"
        ? req.body.message_surface_color_4
        : (req.user.message_surface_color_4 || DEFAULT_MESSAGE_SURFACE_COLOR_4);
    const rawColor5 = typeof req.body?.message_surface_color_5 === "string"
        ? req.body.message_surface_color_5
        : (req.user.message_surface_color_5 || DEFAULT_MESSAGE_SURFACE_COLOR_5);
    if (typeof rawPattern !== "string" || typeof rawColor !== "string") {
        return res.status(400).json({ error: "Invalid message surface" });
    }

    const pattern = normalizeMessageSurfacePattern(rawPattern);
    const surfaceColor = normalizeMessageSurfaceColor(rawColor);
    const surfaceColor2 = normalizeMessageSurfaceColor(rawColor2);
    const surfaceColor3 = normalizeMessageSurfaceColor(rawColor3);
    const surfaceColor4 = normalizeMessageSurfaceColor(rawColor4);
    const surfaceColor5 = normalizeMessageSurfaceColor(rawColor5);
    if (
        !isValidMessageSurfacePattern(pattern)
        || !isValidMessageSurfaceColor(surfaceColor)
        || !isValidMessageSurfaceColor(surfaceColor2)
        || !isValidMessageSurfaceColor(surfaceColor3)
        || !isValidMessageSurfaceColor(surfaceColor4)
        || !isValidMessageSurfaceColor(surfaceColor5)
    ) {
        return res.status(400).json({ error: "Message surface must use a valid pattern and 6-digit hex colours." });
    }

    const now = Date.now();
    await run(
        "UPDATE users SET message_surface_pattern = ?, message_surface_color = ?, message_surface_color_2 = ?, message_surface_color_3 = ?, message_surface_color_4 = ?, message_surface_color_5 = ?, updated_at = ? WHERE id = ?",
        [pattern, surfaceColor, surfaceColor2, surfaceColor3, surfaceColor4, surfaceColor5, now, req.user.id]
    );
    req.user.message_surface_pattern = pattern;
    req.user.message_surface_color = surfaceColor;
    req.user.message_surface_color_2 = surfaceColor2;
    req.user.message_surface_color_3 = surfaceColor3;
    req.user.message_surface_color_4 = surfaceColor4;
    req.user.message_surface_color_5 = surfaceColor5;

    return res.json({ ok: true, user: toProfile(req.user) });
});

app.put("/api/me/profile-surfaces", requireAuth, async (req, res) => {
    const changes = validateProfileSurfaces(req.body?.profile_surfaces);
    if (!changes) {
        return res.status(400).json({ error: "Invalid profile background." });
    }

    req.user.profile_surfaces = await withWriteTransaction(async (write, read) => {
        const user = await read("SELECT profile_surfaces FROM users WHERE id = ?", [req.user.id]);
        const surfaces = readProfileSurfaces(user?.profile_surfaces);
        for (const [key, background] of Object.entries(changes)) {
            if (background) surfaces[key] = background;
            else delete surfaces[key];
        }
        const stored = JSON.stringify(surfaces);
        await write("UPDATE users SET profile_surfaces = ?, updated_at = ? WHERE id = ?", [stored, Date.now(), req.user.id]);
        return stored;
    });
    return res.set("Cache-Control", "private, no-store").json({ ok: true, user: toProfile(req.user) });
});

app.post("/api/reauth", requireAuth, limitPasswordConfirmation, async (req, res) => {
    const password = req.body?.password;
    if (typeof password !== "string" || !password) {
        return res.status(400).json({ error: "Password required" });
    }

    const user = await get("SELECT * FROM users WHERE id = ?", [req.user.id]);
    const ok = user ? await argon2.verify(user.password_hash, password) : false;
    if (!ok) {
        return res.status(401).json({ error: "Invalid credentials" });
    }

    req.session.recentlyReauthedUntil = Date.now() + 5 * 60 * 1000;
    return res.json({ ok: true });
});

mountPasswordSecurity(app, {
    sessionSecret: SESSION_SECRET,
    regenerateSession,
    saveSession,
    closePasswordSessions
});

app.post("/api/logout-others", requireAuth, requireRecentAuth, async (req, res) => {
    const { id, session_version: version } = req.user;
    const { changes } = await run("UPDATE users SET session_version = session_version + 1 WHERE id = ? AND session_version = ?", [id, version]);
    if (!changes) return res.status(409).json({ error: "Your security settings changed. Sign in again and retry." });
    req.session.sessionVersion = version + 1;
    try {
        await saveSession(req);
    } catch (error) {
        closePasswordSessions(id, version);
        throw error;
    }
    closePasswordSessions(id, version, req.sessionID);
    return res.json({ ok: true });
});

app.post("/api/forgot-password", resetLimiter, async (req, res) => {
    const timestamp = new Date().toISOString();
    console.log(`[FORGOT PASSWORD] ${timestamp}`);

    try {
        const raw = req.body?.emailOrUsername || "";
        const identifier = typeof raw === "string" ? raw.trim() : "";

        const user = await resolveUserByIdentifier(identifier);
        const otp = user && await issueResetCode(user);
        if (otp) {
            if (isSmtpConfigured()) {
                await sendOtp({ email: user.email, otp });
            } else if (process.env.NODE_ENV === "development") {
                console.log(`[DEV OTP] ${identifier}: ${otp}`);
            }
        }

        return res.json({ ok: true, message: "If an account matches, we sent a verification code." });
    } catch (error) {
        console.error("Forgot-password error:", error);
        return res.json({ ok: true, message: "If an account matches, we sent a verification code." });
    }
});

app.post("/api/forgot-username", resetLimiter, async (req, res) => {
    const rawEmail = req.body?.email || "";
    const email = normalizeEmail(rawEmail);

    const user = await getUserByEmail(email);
    if (user) {
        await sendUsername({
            email: user.email,
            username: formatUserHandle(user.public_username || user.username, user.discriminator)
        });
    }

    return res.json({ ok: true, message: "If an account matches, we sent your handle." });
});

app.post("/api/verify-reset", resetLimiter, async (req, res) => {
    const raw = req.body?.emailOrUsername || "";
    const otp = req.body?.otp || "";
    const newPassword = req.body?.newPassword || "";

    const user = await resolveUserByIdentifier(raw);
    if (!await resetPassword(user, otp, newPassword)) {
        return res.status(400).json({ error: "Invalid or expired code" });
    }
    closePasswordSessions(user.id, user.session_version);
    return res.json({ ok: true });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
    if (!req.url || !req.url.startsWith("/ws")) {
        socket.destroy();
        return;
    }
    let revision = sessionRevision;
    sessionMiddleware(req, {}, async () => {
        if (!req.session?.userId) {
            socket.destroy();
            return;
        }
        try {
            do {
                if (revision !== sessionRevision) {
                    revision = sessionRevision;
                    await new Promise((resolve, reject) => req.session.reload(error => error ? reject(error) : resolve()));
                }
                const user = await get("SELECT id, session_version FROM users WHERE id = ?", [req.session.userId]);
                if (!user || req.session.sessionVersion !== user.session_version) {
                    socket.destroy();
                    return;
                }
            } while (revision !== sessionRevision);
            wss.handleUpgrade(req, socket, head, (ws) => {
                ws.userId = req.session.userId;
                ws.sessionId = req.sessionID;
                ws.sessionVersion = req.session.sessionVersion;
                ws.subscriptions = new Set();
                ws.pendingSubscriptions = new Map();
                wss.emit("connection", ws, req);
            });
        } catch (error) {
            socket.destroy();
        }
    });
});

wss.on("connection", (ws) => {
    markUserConnected(ws.userId);

    ws.on("message", async (data) => {
        let payload = null;
        try {
            payload = JSON.parse(data.toString());
        } catch (error) {
            return;
        }
        if (!payload || typeof payload.type !== "string") {
            return;
        }
        if (payload.type === "subscribe") {
            const channelId = Number(payload.channelId);
            if (!Number.isFinite(channelId)) {
                return;
            }
            const request = Symbol();
            ws.pendingSubscriptions.set(channelId, request);
            let revision, allowed;
            do {
                revision = membershipRevision;
                allowed = await canReadChannel(ws.userId, channelId);
                if (ws.readyState !== 1 || ws.pendingSubscriptions.get(channelId) !== request) return;
                // A role change, departure or deletion can invalidate an in-flight check.
            } while (revision !== membershipRevision);
            ws.pendingSubscriptions.delete(channelId);
            if (!allowed) {
                ws.send(JSON.stringify({ type: "error", message: "Forbidden" }));
                return;
            }
            addToRoom(channelId, ws);
            ws.send(JSON.stringify({ type: "subscribed", channelId }));
            return;
        }
        if (payload.type === "unsubscribe") {
            const channelId = Number(payload.channelId);
            if (!Number.isFinite(channelId)) {
                return;
            }
            ws.pendingSubscriptions.delete(channelId);
            removeFromRoom(channelId, ws);
        }
    });

    ws.on("close", () => {
        const channels = Array.from(ws.subscriptions);
        channels.forEach((channelId) => removeFromRoom(channelId, ws));
        markUserDisconnected(ws.userId);
    });
});

const start = async () => {
    await init();
    await initPasswordSecurity();
    await initServers();
    await initRoles();
    app.get("*", (req, res, next) => {
        if (req.path.startsWith("/api")) {
            return next();
        }
        if (path.extname(req.path)) {
            return res.status(404).end();
        }
        return res.sendFile(path.join(frontendPath, "index.html"));
    });
    app.use((error, req, res, next) => {
        if (error?.type === "entity.too.large") {
            const message = `Payload too large. Max request size is ${JSON_BODY_LIMIT}.`;
            if (req.path.startsWith("/api")) {
                return res.status(413).json({ error: message });
            }
            return res.status(413).send(message);
        }
        console.error(error);
        if (res.headersSent) {
            return next(error);
        }
        if (req.path.startsWith("/api")) {
            return res.status(500).json({ error: "Internal server error" });
        }
        return res.status(500).send("Internal server error");
    });

    server.listen(PORT, () => {
        console.log(`Omexi server running on http://localhost:${PORT}`);
    });
};

start().catch((error) => {
    console.error("Failed to start server:", error);
    process.exit(1);
});





