(() => {
    "use strict";

    const cacheName = "omexi-group-memberships-v1";
    const cacheKey = (accountId) => new URL(`/cached-group-memberships/${encodeURIComponent(accountId)}`, location.origin).href;
    let changes = Promise.resolve();

    async function read(accountId) {
        try {
            await changes;
            const cache = await caches.open(cacheName);
            const response = await cache.match(cacheKey(accountId));
            const groups = await response?.json();
            return Array.isArray(groups) ? groups : null;
        } catch {
            return null;
        }
    }

    function write(accountId, groups) {
        const snapshot = groups.map(({ invite_code, is_owner, ...group }) => group);
        changes = changes.then(async () => {
            try {
                const cache = await caches.open(cacheName);
                const activeUser = JSON.parse(localStorage.getItem("omexi_active_user"));
                if (String(activeUser?.id ?? "") !== String(accountId)) return;
                await cache.put(cacheKey(accountId), Response.json(snapshot));
            } catch {
                // The in-memory listing is still available if local storage is unavailable.
            }
        });
        return changes;
    }

    function clear(accountId) {
        changes = changes.then(async () => {
            try {
                const cache = await caches.open(cacheName);
                await cache.delete(cacheKey(accountId));
            } catch {
                // An unavailable cache cannot supply a snapshot.
            }
        });
        return changes;
    }

    window.omexiGroupMemberships = Object.freeze({ read, write, clear });
})();
