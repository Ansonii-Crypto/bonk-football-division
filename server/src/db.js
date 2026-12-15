const fs = require("fs");
const path = require("path");
const sqlite3 = require("sqlite3").verbose();
const { allocateInviteCode } = require("./inviteCodes");

const dataDirectory = process.env.OMEXI_DATA_DIR ? path.resolve(process.env.OMEXI_DATA_DIR) : null;
if (dataDirectory) {
    fs.mkdirSync(dataDirectory, { recursive: true });
}
const dbPath = path.join(dataDirectory || path.join(__dirname, ".."), "omexi.db");
const db = new sqlite3.Database(dbPath);
db.configure("busyTimeout", 5000);

const MAX_GROUPS_PER_USER = 20;
const GROUP_LIMIT_REACHED = "GROUP_LIMIT_REACHED";
const RETRYABLE_CODES = new Set(["SQLITE_BUSY", "SQLITE_LOCKED", "SQLITE_IOERR"]);

const sleep = (ms) =>
    new Promise((resolve) => {
        setTimeout(resolve, ms);
    });

const withRetry = async (operation) => {
    const maxAttempts = 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
            return await operation();
        } catch (error) {
            const canRetry = RETRYABLE_CODES.has(error?.code) && attempt < maxAttempts;
            if (!canRetry) {
                throw error;
            }
            await sleep(40 * attempt);
        }
    }
};

const runOn = (connection, sql, params = []) =>
    withRetry(
        () =>
            new Promise((resolve, reject) => {
                connection.run(sql, params, function (err) {
                    if (err) {
                        reject(err);
                        return;
                    }
                    resolve({ lastID: this.lastID, changes: this.changes });
                });
            })
    );

const run = (sql, params = []) => runOn(db, sql, params);

const withWriteTransaction = async (operation, { foreignKeys = true } = {}) => {
    // The private connection keeps unrelated requests out of this transaction.
    const connection = new sqlite3.Database(dbPath);
    connection.configure("busyTimeout", 5000);
    const write = (sql, params) => runOn(connection, sql, params);
    try {
        await write(foreignKeys ? "PRAGMA foreign_keys = ON" : "PRAGMA foreign_keys = OFF");
        await write("BEGIN IMMEDIATE");
        try {
            const result = await operation(write,
                (sql, params) => getOn(connection, sql, params),
                (sql, params) => allOn(connection, sql, params));
            await write("COMMIT");
            return result;
        } catch (error) {
            await write("ROLLBACK").catch(() => {});
            throw error;
        }
    } finally {
        await new Promise((resolve) => connection.close(resolve));
    }
};

const channelTable = (name) => `
    CREATE TABLE IF NOT EXISTS ${name} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL CHECK (type IN ('dm', 'group', 'server')),
        group_id INTEGER REFERENCES groups(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        server_channel_id INTEGER UNIQUE REFERENCES server_channels(id) ON DELETE CASCADE,
        CHECK ((type = 'server') = (server_channel_id IS NOT NULL))
    );
`;

const migrateServerChatChannels = async () => {
    const serverColumn = "SELECT 1 FROM pragma_table_info('channels') WHERE name = 'server_channel_id'";
    if (await get(serverColumn)) return;
    // SQLite requires a table rebuild to extend the existing channel type constraint.
    // Keeping the same IDs preserves the child rows in messages and dm_participants.
    await withWriteTransaction(async (write, read) => {
        if (await read(serverColumn)) return;
        const previousSequence = await read("SELECT seq FROM sqlite_sequence WHERE name = 'channels'");
        await write(channelTable("channels_with_servers"));
        await write(`
            INSERT INTO channels_with_servers (id, type, group_id, created_at)
            SELECT id, type, group_id, created_at FROM channels
        `);
        await write("DROP TABLE channels");
        await write("ALTER TABLE channels_with_servers RENAME TO channels");
        await write("CREATE INDEX idx_channels_group_id ON channels(group_id)");
        if (previousSequence) {
            const { changes } = await write(
                "UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'channels'", [previousSequence.seq]
            );
            if (!changes) await write("INSERT INTO sqlite_sequence (name, seq) VALUES ('channels', ?)", [previousSequence.seq]);
        }
    }, { foreignKeys: false });
};

const createGroupForUser = ({ name, userId, createdAt }) => withWriteTransaction(async (write, read) => {
    const inviteCode = await allocateInviteCode(read);
    const group = await write(
        "INSERT INTO groups (name, invite_code, created_at, owner_user_id) VALUES (?, ?, ?, ?)",
        [name, inviteCode, createdAt, userId]
    );
    await write(
        "INSERT INTO group_members (group_id, user_id, created_at) VALUES (?, ?, ?)",
        [group.lastID, userId, createdAt]
    );
    const channel = await write(
        "INSERT INTO channels (type, group_id, created_at) VALUES ('group', ?, ?)",
        [group.lastID, createdAt]
    );
    return { groupId: group.lastID, channelId: channel.lastID, inviteCode };
});

const getOn = (connection, sql, params = []) =>
    withRetry(
        () =>
            new Promise((resolve, reject) => {
                connection.get(sql, params, (err, row) => {
                    if (err) {
                        reject(err);
                        return;
                    }
                    resolve(row);
                });
            })
    );

const get = (sql, params = []) => getOn(db, sql, params);

const openDmChannel = (userId, otherUserId) => withWriteTransaction(async (write, read) => {
    const existing = await read(`
        SELECT channels.id
        FROM dm_participants viewer
        JOIN dm_participants peer ON peer.channel_id = viewer.channel_id
        JOIN channels ON channels.id = viewer.channel_id AND channels.type = 'dm'
        WHERE viewer.user_id = ? AND peer.user_id = ?
        ORDER BY channels.id
        LIMIT 1`, [userId, otherUserId]);
    let channelId = existing?.id;
    if (!channelId) {
        const createdAt = Date.now();
        const channel = await write("INSERT INTO channels (type, created_at) VALUES ('dm', ?)", [createdAt]);
        channelId = channel.lastID;
        await write(
            "INSERT INTO dm_participants (channel_id, user_id, created_at) VALUES (?, ?, ?), (?, ?, ?)",
            [channelId, userId, createdAt, channelId, otherUserId, createdAt]
        );
    }
    const { changes } = await write(
        "UPDATE dm_participants SET sidebar_state = 'open' WHERE channel_id = ? AND user_id = ? AND sidebar_state IS NOT 'open'",
        [channelId, userId]
    );
    return { channelId, changed: changes > 0 };
});

const allOn = (connection, sql, params = []) =>
    withRetry(
        () =>
            new Promise((resolve, reject) => {
                connection.all(sql, params, (err, rows) => {
                    if (err) {
                        reject(err);
                        return;
                    }
                    resolve(rows);
                });
            })
    );

const all = (sql, params = []) => allOn(db, sql, params);

const init = async () => {
    const inOneDrive = /\\onedrive\\/i.test(dbPath);
    const requestedMode = (process.env.SQLITE_JOURNAL_MODE || (inOneDrive ? "DELETE" : "WAL")).toUpperCase();
    const allowedJournalModes = new Set(["DELETE", "WAL", "TRUNCATE", "PERSIST", "MEMORY", "OFF"]);
    const journalMode = allowedJournalModes.has(requestedMode) ? requestedMode : "DELETE";

    await run(`PRAGMA journal_mode = ${journalMode}`);
    await run("PRAGMA foreign_keys = ON");
    await run(`
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            public_username TEXT DEFAULT '',
            discriminator TEXT NOT NULL,
            display_name TEXT DEFAULT '',
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            session_version INTEGER NOT NULL DEFAULT 0,
            status_text TEXT DEFAULT '',
            message_surface_pattern TEXT DEFAULT 'none',
            message_surface_color TEXT DEFAULT '#F8F5EF',
            message_surface_color_2 TEXT DEFAULT '#D87A52',
            message_surface_color_3 TEXT DEFAULT '#B3613F',
            message_surface_color_4 TEXT DEFAULT '#1B1C1F',
            message_surface_color_5 TEXT DEFAULT '#3F85FF',
            profile_surfaces TEXT NOT NULL DEFAULT '{}'
        );
    `);
    const userColumns = await all("PRAGMA table_info(users)");
    const hasStatusText = userColumns.some((column) => column.name === "status_text");
    if (!hasStatusText) {
        await run("ALTER TABLE users ADD COLUMN status_text TEXT DEFAULT ''");
    }
    const hasDiscriminator = userColumns.some((column) => column.name === "discriminator");
    if (!hasDiscriminator) {
        await run("ALTER TABLE users ADD COLUMN discriminator TEXT NOT NULL DEFAULT '0000'");
    }
    const hasDisplayName = userColumns.some((column) => column.name === "display_name");
    if (!hasDisplayName) {
        await run("ALTER TABLE users ADD COLUMN display_name TEXT DEFAULT ''");
    }
    const hasPublicUsername = userColumns.some((column) => column.name === "public_username");
    if (!hasPublicUsername) {
        await run("ALTER TABLE users ADD COLUMN public_username TEXT DEFAULT ''");
    }
    const hasMessageSurfacePattern = userColumns.some((column) => column.name === "message_surface_pattern");
    if (!hasMessageSurfacePattern) {
        await run("ALTER TABLE users ADD COLUMN message_surface_pattern TEXT DEFAULT 'none'");
    }
    const hasMessageSurfaceColor = userColumns.some((column) => column.name === "message_surface_color");
    if (!hasMessageSurfaceColor) {
        await run("ALTER TABLE users ADD COLUMN message_surface_color TEXT DEFAULT '#F8F5EF'");
    }
    const hasMessageSurfaceColor2 = userColumns.some((column) => column.name === "message_surface_color_2");
    if (!hasMessageSurfaceColor2) {
        await run("ALTER TABLE users ADD COLUMN message_surface_color_2 TEXT DEFAULT '#D87A52'");
    }
    const hasMessageSurfaceColor3 = userColumns.some((column) => column.name === "message_surface_color_3");
    if (!hasMessageSurfaceColor3) {
        await run("ALTER TABLE users ADD COLUMN message_surface_color_3 TEXT DEFAULT '#B3613F'");
    }
    const hasMessageSurfaceColor4 = userColumns.some((column) => column.name === "message_surface_color_4");
    if (!hasMessageSurfaceColor4) {
        await run("ALTER TABLE users ADD COLUMN message_surface_color_4 TEXT DEFAULT '#1B1C1F'");
    }
    const hasMessageSurfaceColor5 = userColumns.some((column) => column.name === "message_surface_color_5");
    if (!hasMessageSurfaceColor5) {
        await run("ALTER TABLE users ADD COLUMN message_surface_color_5 TEXT DEFAULT '#3F85FF'");
    }
    if (!userColumns.some((column) => column.name === "profile_surfaces")) {
        await run("ALTER TABLE users ADD COLUMN profile_surfaces TEXT NOT NULL DEFAULT '{}'");
    }
    await run("UPDATE users SET public_username = username WHERE public_username IS NULL OR TRIM(public_username) = ''");
    await run("UPDATE users SET message_surface_pattern = 'none' WHERE message_surface_pattern IS NULL OR TRIM(message_surface_pattern) = ''");
    await run("UPDATE users SET message_surface_color = '#F8F5EF' WHERE message_surface_color IS NULL OR TRIM(message_surface_color) = ''");
    await run("UPDATE users SET message_surface_color_2 = '#D87A52' WHERE message_surface_color_2 IS NULL OR TRIM(message_surface_color_2) = ''");
    await run("UPDATE users SET message_surface_color_3 = '#B3613F' WHERE message_surface_color_3 IS NULL OR TRIM(message_surface_color_3) = ''");
    await run("UPDATE users SET message_surface_color_4 = '#1B1C1F' WHERE message_surface_color_4 IS NULL OR TRIM(message_surface_color_4) = ''");
    await run("UPDATE users SET message_surface_color_5 = '#3F85FF' WHERE message_surface_color_5 IS NULL OR TRIM(message_surface_color_5) = ''");
    await run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_handle_nocase
        ON users(COALESCE(NULLIF(public_username, ''), username) COLLATE NOCASE, discriminator)`);
    await run("DROP INDEX IF EXISTS idx_users_public_username_discriminator");
    await run(`
        CREATE TABLE IF NOT EXISTS user_profile_images (
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            kind TEXT NOT NULL CHECK (kind IN ('avatar', 'banner')),
            content_type TEXT NOT NULL,
            content BLOB NOT NULL,
            revision TEXT NOT NULL,
            crop_json TEXT,
            PRIMARY KEY (user_id, kind)
        );
    `);
    if (!(await all("PRAGMA table_info(user_profile_images)")).some((column) => column.name === "crop_json")) {
        await run("ALTER TABLE user_profile_images ADD COLUMN crop_json TEXT");
    }
    const missingDiscriminator = await all(
        "SELECT id FROM users WHERE discriminator IS NULL OR discriminator = ''"
    );
    if (missingDiscriminator.length) {
        for (const row of missingDiscriminator) {
            const value = String(Math.floor(Math.random() * 10000)).padStart(4, "0");
            await run("UPDATE users SET discriminator = ? WHERE id = ?", [value, row.id]);
        }
    }
    await run(`
        CREATE TABLE IF NOT EXISTS password_reset_otps (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            otp_hash TEXT NOT NULL,
            expires_at INTEGER NOT NULL,
            used_at INTEGER,
            created_at INTEGER NOT NULL,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
    `);
    await run("CREATE INDEX IF NOT EXISTS idx_password_otps_user_id ON password_reset_otps(user_id);");
    await run("CREATE INDEX IF NOT EXISTS idx_password_otps_expires_at ON password_reset_otps(expires_at);");

    await run(`
        CREATE TABLE IF NOT EXISTS groups (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            invite_code TEXT,
            description TEXT DEFAULT '',
            created_at INTEGER NOT NULL,
            owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL
        );
    `);
    const groupColumns = await all("PRAGMA table_info(groups)");
    if (!groupColumns.some((column) => column.name === "chat_background")) {
        await run("ALTER TABLE groups ADD COLUMN chat_background TEXT");
    }
    const hasInviteCode = groupColumns.some((column) => column.name === "invite_code");
    if (!hasInviteCode) {
        await run("ALTER TABLE groups ADD COLUMN invite_code TEXT");
    }
    await run("CREATE INDEX IF NOT EXISTS idx_groups_invite_code ON groups(invite_code)");
    const hasBannerUrl = groupColumns.some((column) => column.name === "banner_url");
    if (!hasBannerUrl) {
        await run("ALTER TABLE groups ADD COLUMN banner_url TEXT");
    }
    const hasIconUrl = groupColumns.some((column) => column.name === "icon_url");
    if (!hasIconUrl) {
        await run("ALTER TABLE groups ADD COLUMN icon_url TEXT");
    }
    const hasLayoutJson = groupColumns.some((column) => column.name === "layout_json");
    if (!hasLayoutJson) {
        await run("ALTER TABLE groups ADD COLUMN layout_json TEXT");
    }
    const hasGradientMode = groupColumns.some((column) => column.name === "gradient_mode");
    if (!hasGradientMode) {
        await run("ALTER TABLE groups ADD COLUMN gradient_mode TEXT");
    }
    const hasGradientStart = groupColumns.some((column) => column.name === "gradient_start");
    if (!hasGradientStart) {
        await run("ALTER TABLE groups ADD COLUMN gradient_start TEXT");
    }
    const hasGradientEnd = groupColumns.some((column) => column.name === "gradient_end");
    if (!hasGradientEnd) {
        await run("ALTER TABLE groups ADD COLUMN gradient_end TEXT");
    }
    const hasDescription = groupColumns.some((column) => column.name === "description");
    if (!hasDescription) {
        await run("ALTER TABLE groups ADD COLUMN description TEXT DEFAULT ''");
    }

    await run(`
        CREATE TABLE IF NOT EXISTS group_layout_templates (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            layout_json TEXT NOT NULL,
            gradient_mode TEXT NOT NULL DEFAULT 'gradient',
            gradient_start TEXT NOT NULL DEFAULT '#f7c29a',
            gradient_end TEXT NOT NULL DEFAULT '#d87a52',
            created_by_user_id INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE CASCADE
        );
    `);
    await run("CREATE INDEX IF NOT EXISTS idx_group_layout_templates_created_at ON group_layout_templates(created_at DESC, id DESC);");
    await run("CREATE INDEX IF NOT EXISTS idx_group_layout_templates_creator ON group_layout_templates(created_by_user_id);");

    await run(`
        CREATE TABLE IF NOT EXISTS group_members (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            group_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            UNIQUE(group_id, user_id),
            FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
    `);
    await run("CREATE INDEX IF NOT EXISTS idx_group_members_group_id ON group_members(group_id);");
    await run("CREATE INDEX IF NOT EXISTS idx_group_members_user_id ON group_members(user_id);");
    if (!groupColumns.some((column) => column.name === "owner_user_id")) {
        await run("BEGIN IMMEDIATE");
        try {
            const columns = await all("PRAGMA table_info(groups)");
            if (!columns.some((column) => column.name === "owner_user_id")) {
                await run("ALTER TABLE groups ADD COLUMN owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL");
                // The creator's membership and group shared one timestamp in older releases.
                await run(`
                    UPDATE groups
                    SET owner_user_id = (
                        SELECT MIN(member.user_id)
                        FROM group_members member
                        LEFT JOIN users ON users.id = member.user_id
                        WHERE member.group_id = groups.id AND member.created_at = groups.created_at
                        HAVING COUNT(*) = 1 AND COUNT(users.id) = 1
                    )
                `);
            }
            await run("COMMIT");
        } catch (error) {
            await run("ROLLBACK").catch(() => {});
            throw error;
        }
    }
    // Check at the point of insertion so concurrent creates and joins share the same limit.
    await run(`
        CREATE TRIGGER IF NOT EXISTS group_members_enforce_user_limit
        BEFORE INSERT ON group_members
        WHEN NOT EXISTS (
            SELECT 1 FROM group_members WHERE group_id = NEW.group_id AND user_id = NEW.user_id
        ) AND (
            SELECT COUNT(*) FROM group_members WHERE user_id = NEW.user_id
        ) >= ${MAX_GROUPS_PER_USER}
        BEGIN
            SELECT RAISE(ABORT, '${GROUP_LIMIT_REACHED}');
        END;
    `);

    await run(channelTable("channels"));
    await run("CREATE INDEX IF NOT EXISTS idx_channels_group_id ON channels(group_id);");

    await run(`
        CREATE TABLE IF NOT EXISTS dm_participants (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            channel_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            sidebar_state TEXT CHECK (sidebar_state IN ('open', 'closed')),
            UNIQUE(channel_id, user_id),
            FOREIGN KEY (channel_id) REFERENCES channels(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
    `);
    await run("CREATE INDEX IF NOT EXISTS idx_dm_participants_channel_id ON dm_participants(channel_id);");
    await run("CREATE INDEX IF NOT EXISTS idx_dm_participants_user_id ON dm_participants(user_id);");
    const dmParticipantColumns = await all("PRAGMA table_info(dm_participants)");
    if (!dmParticipantColumns.some((column) => column.name === "sidebar_state")) {
        await run("ALTER TABLE dm_participants ADD COLUMN sidebar_state TEXT CHECK (sidebar_state IN ('open', 'closed'))");
    }

    await run(`
        CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            channel_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            body TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER,
            reply_to_id INTEGER,
            reply_to_ids TEXT,
            code_block TEXT,
            FOREIGN KEY (channel_id) REFERENCES channels(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
    `);
    await run("CREATE INDEX IF NOT EXISTS idx_messages_channel_id ON messages(channel_id);");
    await run("CREATE INDEX IF NOT EXISTS idx_messages_user_id ON messages(user_id);");
    const messageColumns = await all("PRAGMA table_info(messages)");
    if (!messageColumns.some((column) => column.name === "updated_at")) {
        await run("ALTER TABLE messages ADD COLUMN updated_at INTEGER");
    }
    if (!messageColumns.some((column) => column.name === "reply_to_id")) {
        await run("ALTER TABLE messages ADD COLUMN reply_to_id INTEGER");
    }
    if (!messageColumns.some((column) => column.name === "reply_to_ids")) {
        await run("ALTER TABLE messages ADD COLUMN reply_to_ids TEXT");
    }
    if (!messageColumns.some((column) => column.name === "code_block")) {
        await run("ALTER TABLE messages ADD COLUMN code_block TEXT");
    }

    await run(`
        CREATE TABLE IF NOT EXISTS notes_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            text TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER,
            reply_to_id INTEGER,
            reply_to_ids TEXT,
            code_block TEXT,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
    `);
    await run("CREATE INDEX IF NOT EXISTS idx_notes_messages_user_id ON notes_messages(user_id);");
    const noteColumns = await all("PRAGMA table_info(notes_messages)");
    if (!noteColumns.some((column) => column.name === "updated_at")) {
        await run("ALTER TABLE notes_messages ADD COLUMN updated_at INTEGER");
    }
    if (!noteColumns.some((column) => column.name === "reply_to_id")) {
        await run("ALTER TABLE notes_messages ADD COLUMN reply_to_id INTEGER");
    }
    if (!noteColumns.some((column) => column.name === "reply_to_ids")) {
        await run("ALTER TABLE notes_messages ADD COLUMN reply_to_ids TEXT");
    }
    if (!noteColumns.some((column) => column.name === "code_block")) {
        await run("ALTER TABLE notes_messages ADD COLUMN code_block TEXT");
    }

    await run(`
        CREATE TABLE IF NOT EXISTS friend_requests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            requester_user_id INTEGER NOT NULL,
            recipient_user_id INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            UNIQUE(requester_user_id, recipient_user_id),
            FOREIGN KEY (requester_user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (recipient_user_id) REFERENCES users(id) ON DELETE CASCADE
        );
    `);
    await run("CREATE INDEX IF NOT EXISTS idx_friend_requests_requester_user_id ON friend_requests(requester_user_id);");
    await run("CREATE INDEX IF NOT EXISTS idx_friend_requests_recipient_user_id ON friend_requests(recipient_user_id);");

    await run(`
        CREATE TABLE IF NOT EXISTS friends (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_one_id INTEGER NOT NULL,
            user_two_id INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            UNIQUE(user_one_id, user_two_id),
            CHECK (user_one_id < user_two_id),
            FOREIGN KEY (user_one_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (user_two_id) REFERENCES users(id) ON DELETE CASCADE
        );
    `);
    await run("CREATE INDEX IF NOT EXISTS idx_friends_user_one_id ON friends(user_one_id);");
    await run("CREATE INDEX IF NOT EXISTS idx_friends_user_two_id ON friends(user_two_id);");

    await run(`
        CREATE TABLE IF NOT EXISTS friend_codes (
            user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            code TEXT NOT NULL UNIQUE COLLATE BINARY
                CHECK (length(code) = 12 AND code NOT GLOB '*[^A-Za-z0-9]*')
        );
    `);
    // Exceptions survive disabling or replacing a code.
    await run(`
        CREATE TABLE IF NOT EXISTS friend_code_blocks (
            owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            PRIMARY KEY (owner_id, blocked_id),
            CHECK (owner_id != blocked_id)
        );
    `);
    await run("CREATE INDEX IF NOT EXISTS idx_friend_code_blocks_blocked ON friend_code_blocks(blocked_id);");
};

module.exports = {
    dataDirectory,
    db,
    run,
    get,
    all,
    init,
    createGroupForUser,
    withWriteTransaction,
    migrateServerChatChannels,
    openDmChannel,
    MAX_GROUPS_PER_USER,
    GROUP_LIMIT_REACHED
};

