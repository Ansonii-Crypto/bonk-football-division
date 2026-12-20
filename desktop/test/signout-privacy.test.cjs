const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const frontend = path.join(__dirname, "../../frontend/js");
const script = (name) => fs.readFileSync(path.join(frontend, name), "utf8");

test("sign-out clears the departing account's transient data and keeps durable settings", async () => {
    const storage = new Map();
    for (const id of [1, 2]) {
        for (const key of ["dm_focus", "group_active", "friend_requests", "user_preferences", "mock_threads"]) {
            storage.set(`omexi_${key}:id:${id}`, "saved");
        }
    }
    storage.set("omexi_active_user", JSON.stringify({ id: 1 }));
    storage.set("omexi_remembered_handle", "saved");
    storage.set("omexi_active_view", "groups");
    const memberships = new Map();
    const cache = {
        put: async (key, value) => memberships.set(key, value),
        delete: async (key) => memberships.delete(key)
    };
    let offline = true;
    const notifications = [];
    const window = {
        addEventListener() {},
        dispatchEvent(event) { notifications.push(event); },
        location: {},
        omexiApi: { logout: async () => {
            if (offline) throw new TypeError("Failed to fetch");
        } }
    };
    let signOut;
    const document = {
        addEventListener() {},
        getElementById: () => null,
        querySelectorAll: () => [],
        querySelector: (selector) => selector.includes('.ghost[href="/login.html"]')
            ? { addEventListener: (_, listener) => { signOut = listener; } }
            : null
    };
    const env = vm.createContext({
        document, window, URL, Response, CustomEvent,
        location: { origin: "https://omexi.example" },
        localStorage: {
            getItem: (key) => storage.get(key) ?? null,
            removeItem: (key) => storage.delete(key)
        },
        caches: { open: async () => cache }
    });
    vm.runInContext(script("group-memberships.js"), env);
    vm.runInContext(script("main.js"), env);
    const groups = window.omexiGroupMemberships;
    await groups.write(1, [{ id: 7 }]);
    const accountKey = "https://omexi.example/cached-group-memberships/";
    memberships.set(accountKey + "2", "other account");
    assert.ok(memberships.has(accountKey + "1"));
    await signOut({ preventDefault() {} });
    assert.ok(memberships.has(accountKey + "1"));
    assert.ok(storage.has("omexi_active_user"));
    assert.equal(window.location.href, undefined);
    assert.equal(notifications[0]?.type, "omexi:toast");
    assert.equal(notifications[0]?.detail.variant, "error");
    offline = false;
    await signOut({ preventDefault() {} });
    await groups.write(1, [{ id: 7 }]); // A request completed after sign-out.
    assert.equal(memberships.has(accountKey + "1"), false);
    assert.ok(memberships.has(accountKey + "2"));
    for (const key of ["dm_focus", "group_active", "friend_requests"]) {
        assert.equal(storage.has(`omexi_${key}:id:1`), false);
        assert.ok(storage.has(`omexi_${key}:id:2`));
    }
    for (const key of ["omexi_remembered_handle", "omexi_user_preferences:id:1", "omexi_mock_threads:id:1"]) {
        assert.ok(storage.has(key));
    }
    assert.equal(storage.has("omexi_active_user"), false);
    assert.equal(storage.has("omexi_active_view"), false);
    assert.equal(window.location.href, "/login.html");
});
