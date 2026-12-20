const argon2 = require("argon2");
const { createHmac, randomInt } = require("node:crypto");
const rateLimit = require("express-rate-limit");
const { get, run, withWriteTransaction } = require("./db");
const { requireAuth, requireRecentAuth } = require("./auth");
const { validatePassword } = require("./validate");

const pinPattern = /^[A-Za-z0-9]{6}$/;
const pinAttempts = 5;
const pinWindowMs = 15 * 60 * 1000;
const limitPasswordConfirmation = rateLimit({
    windowMs: pinWindowMs,
    max: 10,
    keyGenerator: req => String(req.user.id),
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many verification attempts. Try again later." }
});

function initPasswordSecurity() {
    return run(`
        CREATE TABLE IF NOT EXISTS password_change_pins (
            user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            pin_hash TEXT NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            window_started_at INTEGER NOT NULL DEFAULT 0
        )
    `);
}

function isPin(value) {
    return typeof value === "string" && pinPattern.test(value);
}

async function retireResetCodes(write, userId, now) {
    await write("UPDATE password_reset_otps SET used_at = ? WHERE user_id = ? AND used_at IS NULL", [now, userId]);
}

async function issueResetCode(user) {
    const code = String(randomInt(100000, 1000000));
    const hash = await argon2.hash(code, { type: argon2.argon2id });
    return withWriteTransaction(async (write, read) => {
        // A password or email change during hashing cancels the pending request.
        if (!await read("SELECT 1 FROM users WHERE id = ? AND session_version = ? AND email = ?",
            [user.id, user.session_version, user.email])) return null;
        const now = Date.now();
        await retireResetCodes(write, user.id, now);
        await write(
            "INSERT INTO password_reset_otps (user_id, otp_hash, expires_at, created_at) VALUES (?, ?, ?, ?)",
            [user.id, hash, now + 10 * 60 * 1000, now]
        );
        return code;
    });
}

async function resetPassword(user, code, newPassword) {
    if (!user || typeof code !== "string" || !/^\d{6}$/.test(code) || !validatePassword(newPassword)) return false;
    const latest = await get(
        "SELECT id, otp_hash FROM password_reset_otps WHERE user_id = ? AND used_at IS NULL AND expires_at > ? ORDER BY id DESC LIMIT 1",
        [user.id, Date.now()]
    );
    if (!latest || !await argon2.verify(latest.otp_hash, code)) return false;
    const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });
    return withWriteTransaction(async (write, read) => {
        // Keep expensive hashing outside the transaction, then recheck the proof under the lock.
        const now = Date.now();
        if (!await read(
            "SELECT 1 FROM password_reset_otps WHERE id = ? AND user_id = ? AND used_at IS NULL AND expires_at > ?",
            [latest.id, user.id, now]
        )) return false;
        const { changes } = await write(`
            UPDATE users SET password_hash = ?, updated_at = ?, session_version = session_version + 1
            WHERE id = ? AND session_version = ?
        `, [passwordHash, now, user.id, user.session_version]);
        if (!changes) return false;
        await retireResetCodes(write, user.id, now);
        return true;
    });
}

function requirePasswordChangeProof(req, res, next) {
    if (Object.hasOwn(req.body ?? {}, "pin")) return next();
    return requireRecentAuth(req, res, next);
}

// Reserve an attempt before doing expensive verification. The write
// transaction makes the limit apply across concurrent requests and devices.
function reservePinAttempt(user) {
    return withWriteTransaction(async (write, read) => {
        const record = await read(`
            SELECT p.pin_hash, p.attempts, p.window_started_at
            FROM password_change_pins p JOIN users u ON u.id = p.user_id
            WHERE p.user_id = ? AND u.session_version = ?
        `, [user.id, user.session_version]);
        if (!record) return null;

        const now = Date.now();
        const inWindow = record.window_started_at + pinWindowMs > now;
        if (inWindow && record.attempts >= pinAttempts) {
            return { retryAfter: Math.ceil((record.window_started_at + pinWindowMs - now) / 1000) };
        }

        await write("UPDATE password_change_pins SET attempts = ?, window_started_at = ? WHERE user_id = ?", [
            inWindow ? record.attempts + 1 : 1,
            inWindow ? record.window_started_at : now,
            user.id
        ]);
        return { hash: record.pin_hash };
    });
}

function mountPasswordSecurity(app, { sessionSecret, regenerateSession, saveSession, closePasswordSessions }) {
    // A database backup by itself cannot verify guesses against the short PIN.
    const secret = createHmac("sha256", sessionSecret).update("omexi:password-change-pin:v1").digest();
    const path = "/api/me/password-pin";

    app.get(path, requireAuth, async (req, res) => {
        const record = await get("SELECT 1 FROM password_change_pins WHERE user_id = ?", [req.user.id]);
        return res.set("Cache-Control", "no-store").json({ configured: Boolean(record) });
    });

    async function managePin(req, res) {
        const { password, pin } = req.body ?? {};
        const remove = req.method === "DELETE";
        if (typeof password !== "string" || !password) {
            return res.status(400).json({ error: "Current password required." });
        }
        if (!remove && !isPin(pin)) {
            return res.status(400).json({ error: "Use exactly six letters or numbers for your PIN." });
        }

        const user = req.user;
        const current = await get("SELECT password_hash FROM users WHERE id = ? AND session_version = ?", [
            user.id, user.session_version
        ]);
        if (!current || !await argon2.verify(current.password_hash, password)) {
            return res.status(401).json({ error: "Invalid credentials" });
        }
        const pinHash = remove ? null : await argon2.hash(pin, { type: argon2.argon2id, secret });
        const updated = await withWriteTransaction(async (write, read) => {
            const valid = await read("SELECT 1 FROM users WHERE id = ? AND session_version = ?", [
                user.id, user.session_version
            ]);
            if (!valid) return false;
            if (remove) {
                await write("DELETE FROM password_change_pins WHERE user_id = ?", [user.id]);
            } else {
                await write(`
                    INSERT INTO password_change_pins (user_id, pin_hash) VALUES (?, ?)
                    ON CONFLICT(user_id) DO UPDATE SET
                        pin_hash = excluded.pin_hash, attempts = 0, window_started_at = 0
                `, [user.id, pinHash]);
            }
            return true;
        });
        if (!updated) return res.status(401).json({ error: "Session expired" });
        return res.json({ configured: !remove });
    }

    app.put(path, requireAuth, limitPasswordConfirmation, managePin);
    app.delete(path, requireAuth, limitPasswordConfirmation, managePin);

    app.post("/api/change-password", requireAuth, requirePasswordChangeProof, async (req, res) => {
        const { newPassword, pin } = req.body ?? {};
        if (!validatePassword(newPassword)) {
            return res.status(400).json({ error: "Invalid password" });
        }

        const user = req.user;
        let pinHash = null;
        if (Object.hasOwn(req.body, "pin")) {
            if (!isPin(pin)) return res.status(400).json({ error: "Enter your six-character PIN." });
            const attempt = await reservePinAttempt(user);
            if (attempt?.retryAfter) {
                return res.set("Retry-After", String(attempt.retryAfter)).status(429).json({
                    error: "Too many incorrect PIN attempts. Try later or use your current password."
                });
            }
            if (!attempt || !await argon2.verify(attempt.hash, pin, { secret })) {
                return res.status(401).json({ error: "Invalid PIN" });
            }
            pinHash = attempt.hash;
        }

        const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });
        const changed = await withWriteTransaction(async (write, read) => {
            if (pinHash && !await read("SELECT 1 FROM password_change_pins WHERE user_id = ? AND pin_hash = ?", [user.id, pinHash])) {
                return false;
            }
            const { changes } = await write(`
                UPDATE users SET password_hash = ?, updated_at = ?, session_version = session_version + 1
                WHERE id = ? AND session_version = ?
            `, [passwordHash, Date.now(), user.id, user.session_version]);
            if (!changes) return false;
            await retireResetCodes(write, user.id, Date.now());
            await write("UPDATE password_change_pins SET attempts = 0, window_started_at = 0 WHERE user_id = ?", [user.id]);
            return true;
        });
        if (!changed) return res.status(409).json({ error: "Your security settings changed. Sign in again and retry." });

        closePasswordSessions(user.id, user.session_version);
        await regenerateSession(req);
        req.session.userId = user.id;
        req.session.sessionVersion = user.session_version + 1;
        await saveSession(req);
        return res.json({ ok: true });
    });
}

module.exports = { initPasswordSecurity, mountPasswordSecurity, limitPasswordConfirmation, issueResetCode, resetPassword };
