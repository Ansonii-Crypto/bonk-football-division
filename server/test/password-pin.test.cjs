const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");
const argon2 = require("argon2");
const sqlite = require("sqlite3");
const WebSocket = require("ws");

const pinRoute = "me/password-pin";
const currentPassword = "fixture-password-1";
const nextPassword = "fixture-password-2";
const pin = "09PaZx";

async function startFixture(t) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "omexi-password-pin-"));
    const secret = randomBytes(32).toString("hex");
    const reservation = net.createServer().listen(0, "127.0.0.1");
    await once(reservation, "listening");
    const { port } = reservation.address();
    await new Promise(resolve => reservation.close(resolve));
    let server;

    async function stop() {
        if (server && server.exitCode === null && server.signalCode === null) {
            const exited = once(server, "exit");
            server.kill();
            await exited;
        }
    }

    async function start() {
        server = spawn(process.execPath, [path.resolve(__dirname, "../src/index.js")], {
            cwd: directory,
            windowsHide: true,
            env: {
                ...process.env,
                OMEXI_DATA_DIR: directory,
                NODE_ENV: "test",
                PORT: String(port),
                SESSION_SECRET: secret,
                TRUST_PROXY_HOPS: "0"
            }
        });
        let output = "";
        server.stdout.on("data", value => { output += value; });
        server.stderr.on("data", value => { output += value; });
        for (let i = 0; i < 150 && server.exitCode === null; i++) {
            if (output.includes("Omexi server running")) return;
            await delay(50);
        }
        assert.fail("Could not start password PIN fixture. " + output);
    }

    t.after(async () => {
        await stop();
        assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
        await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
    });
    await start();
    return {
        url: "http://127.0.0.1:" + port,
        database: path.join(directory, "omexi.db"),
        async restart() {
            await stop();
            await start();
        }
    };
}

async function pinHashFor(database, userId) {
    const db = new sqlite.Database(database, sqlite.OPEN_READONLY);
    try {
        return await new Promise((resolve, reject) => {
            db.get("SELECT pin_hash FROM password_change_pins WHERE user_id = ?", [userId], (error, row) => {
                if (error) reject(error);
                else resolve(row?.pin_hash);
            });
        });
    } finally {
        await new Promise((resolve, reject) => db.close(error => error ? reject(error) : resolve()));
    }
}

test("password-change PINs are limited to active, signed-in accounts", { timeout: 45000 }, async t => {
    const fixture = await startFixture(t);

    async function request(route, { method = "GET", cookie, data } = {}) {
        const response = await fetch(fixture.url + "/api/" + route, {
            method,
            headers: { ...(data && { "Content-Type": "application/json" }), ...(cookie && { Cookie: cookie }) },
            body: data && JSON.stringify(data),
            signal: AbortSignal.timeout(5000)
        });
        return {
            status: response.status,
            body: response.headers.get("content-type")?.startsWith("application/json")
                ? await response.json() : await response.text(),
            cookie: response.headers.get("set-cookie")?.split(";")[0]
        };
    }

    async function expectStatus(expected, route, options) {
        const result = await request(route, options);
        const allowed = Array.isArray(expected) ? expected : [expected];
        assert.ok(allowed.includes(result.status),
            `${options?.method || "GET"} ${route}: expected ${allowed.join(" or ")}, got ${result.status} ${JSON.stringify(result.body)}`);
        return result;
    }

    async function register(username) {
        const result = await expectStatus(200, "register", {
            method: "POST",
            data: { username, email: username + "@example.test", password: currentPassword }
        });
        assert.ok(result.cookie);
        return result.cookie;
    }

    function login(username, password, expected = 200) {
        return expectStatus(expected, "login", { method: "POST", data: { username, password } });
    }

    function configure(cookie, value, password = currentPassword, expected = [200, 204]) {
        return expectStatus(expected, pinRoute, { method: "PUT", cookie, data: { password, pin: value } });
    }

    function change(cookie, value, password = nextPassword, expected = 200) {
        const data = { newPassword: password };
        if (value !== undefined) data.pin = value;
        return expectStatus(expected, "change-password", { method: "POST", cookie, data });
    }

    async function connect(t, cookie) {
        const socket = new WebSocket(fixture.url.replace("http:", "ws:") + "/ws", { headers: { Cookie: cookie } });
        t.after(() => socket.terminate());
        await once(socket, "open", { signal: AbortSignal.timeout(5000) });
        return socket;
    }

    await t.test("signing out other devices preserves this device until local sign-out", async t => {
        const cookie = await register("session-devices");
        const other = (await login("session-devices", currentPassword)).cookie;
        const active = await connect(t, cookie);
        const remote = await connect(t, other);
        const remoteClosed = once(remote, "close", { signal: AbortSignal.timeout(5000) });
        await expectStatus(200, "reauth", { method: "POST", cookie, data: { password: currentPassword } });
        await expectStatus(200, "logout-others", { method: "POST", cookie });
        assert.equal((await remoteClosed)[0], 1008);
        await expectStatus(401, "me", { cookie: other });
        await expectStatus(200, "me", { cookie });
        assert.equal(active.readyState, WebSocket.OPEN);
        const localClosed = once(active, "close", { signal: AbortSignal.timeout(5000) });
        await expectStatus(200, "logout", { method: "POST", cookie });
        assert.equal((await localClosed)[0], 1008);
        await expectStatus(401, "me", { cookie });
    });

    await t.test("recovery retires superseded codes, commits once and closes live sessions", async t => {
        // Issue codes against the temporary database without sending email.
        const previous = process.env.OMEXI_DATA_DIR;
        process.env.OMEXI_DATA_DIR = path.dirname(fixture.database);
        const { db, get, run } = require("../src/db");
        if (previous === undefined) delete process.env.OMEXI_DATA_DIR;
        else process.env.OMEXI_DATA_DIR = previous;
        t.after(() => new Promise(resolve => db.close(resolve)));
        const { issueResetCode } = require("../src/passwordSecurity");
        const username = "recovery-test";
        const cookie = await register(username);
        const user = await get("SELECT id, email, session_version FROM users WHERE email = ?", [username + "@example.test"]);
        const outstanding = () => get("SELECT COUNT(*) AS count FROM password_reset_otps WHERE user_id = ? AND used_at IS NULL", [user.id]);
        const verify = otp => request("verify-reset", {
            method: "POST", data: { emailOrUsername: username, otp, newPassword: nextPassword }
        });
        const expired = await issueResetCode(user);
        await run("UPDATE password_reset_otps SET expires_at = 0 WHERE user_id = ?", [user.id]);
        assert.equal((await verify(expired)).status, 400);
        await issueResetCode(user);
        const code = await issueResetCode(user);
        assert.match(code, /^\d{6}$/);
        assert.equal((await outstanding()).count, 1);
        const socket = await connect(t, cookie);
        const closed = once(socket, "close", { signal: AbortSignal.timeout(5000) });
        const results = await Promise.all([verify(code), verify(code)]);
        assert.deepEqual(results.map(result => result.status).sort(), [200, 400]);
        assert.equal((await closed)[0], 1008);
        await expectStatus(401, "me", { cookie });
        assert.equal((await outstanding()).count, 0);
        assert.equal(await issueResetCode(user), null);
        const fresh = (await login(username, nextPassword)).cookie;
        await issueResetCode({ ...user, session_version: user.session_version + 1 });
        assert.equal((await outstanding()).count, 1);
        await expectStatus(200, "reauth", { method: "POST", cookie: fresh, data: { password: nextPassword } });
        await change(fresh, undefined, currentPassword);
        assert.equal((await outstanding()).count, 0);
    });

    await t.test("requires sign-in and the current password to enroll or remove a PIN", async () => {
        const cookie = await register("pin-enrollment");
        await expectStatus(401, pinRoute);
        await configure(undefined, pin, currentPassword, 401);
        await expectStatus(401, pinRoute, { method: "DELETE", data: { password: currentPassword } });
        await change(undefined, pin, nextPassword, 401);
        assert.deepEqual((await expectStatus(200, pinRoute, { cookie })).body, { configured: false });

        await configure(cookie, pin, "wrong-password", 401);
        for (const invalid of ["12345", "abcdefg", "a b123", "a+1234", "Åb1234", 123456]) {
            await configure(cookie, invalid, currentPassword, 400);
        }
        assert.deepEqual((await expectStatus(200, pinRoute, { cookie })).body, { configured: false });
        await configure(cookie, pin);
        assert.deepEqual((await expectStatus(200, pinRoute, { cookie })).body, { configured: true });
        const profile = (await expectStatus(200, "me", { cookie })).body.user;
        const storedHash = await pinHashFor(fixture.database, profile.id);
        assert.match(storedHash, /^\$argon2id\$/);
        assert.equal(await argon2.verify(storedHash, pin), false, "PIN hash requires the server-held secret");
        await configure(cookie, "001AbZ", pin, 401);
        await expectStatus(401, pinRoute, { method: "DELETE", cookie, data: { password: pin } });
        assert.deepEqual((await expectStatus(200, pinRoute, { cookie })).body, { configured: true });
        await expectStatus([200, 204], pinRoute, { method: "DELETE", cookie, data: { password: currentPassword } });
        assert.deepEqual((await expectStatus(200, pinRoute, { cookie })).body, { configured: false });
    });

    await t.test("changes the password using six case-sensitive characters and expires other sessions", async t => {
        const username = "pin-change";
        let cookie = await register(username);
        await configure(cookie, pin);
        const second = (await login(username, currentPassword)).cookie;
        assert.ok(second);
        assert.notEqual(second, cookie);

        await login(username, pin, 401);
        await expectStatus(400, "reauth", { method: "POST", cookie, data: { pin } });
        await expectStatus(401, "reauth", { method: "POST", cookie, data: { password: pin } });
        await expectStatus(403, "logout-others", { method: "POST", cookie, data: { pin } });
        await change(cookie, undefined, nextPassword, 403);
        await change(cookie, "09pAzX", nextPassword, 401);
        await change(cookie, pin, "short", 400);

        const socket = await connect(t, second);
        const disconnected = once(socket, "close", { signal: AbortSignal.timeout(5000) });
        const changed = await change(cookie, pin);
        cookie = changed.cookie || cookie;
        await expectStatus(200, "me", { cookie });
        await expectStatus(401, "me", { cookie: second });
        assert.equal((await disconnected)[0], 1008, "an older signed-in socket is closed");
        await expectStatus(403, "logout-others", { method: "POST", cookie });
        await change(cookie, undefined, currentPassword, 403);
        assert.deepEqual((await expectStatus(200, pinRoute, { cookie })).body, { configured: true });
        await login(username, currentPassword, 401);
        await login(username, nextPassword);

        const nextPin = "001AbZ";
        await configure(cookie, nextPin, nextPassword);
        await change(cookie, pin, currentPassword, 401);
        await change(cookie, nextPin, currentPassword);
        await login(username, currentPassword);
    });

    await t.test("limits PIN attempts per account across sessions and server restarts", async () => {
        const username = "pin-attempts";
        const first = await register(username);
        await configure(first, pin);
        const second = (await login(username, currentPassword)).cookie;
        assert.ok(second);
        for (let i = 0; i < 5; i++) {
            await change(i % 2 === 0 ? first : second, "Wrong9", nextPassword, i === 4 ? [401, 429] : 401);
        }
        await change(second, pin, nextPassword, 429);
        await fixture.restart();
        const recovered = (await login(username, currentPassword)).cookie;
        await change(recovered, pin, nextPassword, 429);

        const unrelated = await register("pin-separate-account");
        await configure(unrelated, pin);
        await change(unrelated, pin);

        await expectStatus(200, "reauth", { method: "POST", cookie: recovered, data: { password: currentPassword } });
        await change(recovered, undefined);
        await login(username, nextPassword);
    });

    await t.test("two concurrent password changes only commit once", async () => {
        const username = "pin-concurrency";
        const first = await register(username);
        await configure(first, pin);
        const second = (await login(username, currentPassword)).cookie;
        const newPasswords = [nextPassword, "fixture-password-3"];
        const results = await Promise.all([first, second].map((cookie, index) =>
            request("change-password", { method: "POST", cookie, data: { pin, newPassword: newPasswords[index] } })));
        const winner = results.findIndex(result => result.status === 200);
        assert.notEqual(winner, -1, JSON.stringify(results.map(result => result.body)));
        assert.ok([401, 409].includes(results[1 - winner].status), "only one password update succeeds");
        await login(username, newPasswords[winner]);
        await login(username, newPasswords[1 - winner], 401);
    });
});
