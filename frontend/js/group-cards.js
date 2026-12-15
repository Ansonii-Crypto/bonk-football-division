(function () {
    "use strict";

    const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[character]));
    const nameOf = (group) => typeof group?.name === "string" && group.name.trim() ? group.name.trim() : "Untitled group";
    const storageKey = (accountKey) => `omexi_group_favorites:${encodeURIComponent(String(accountKey || "local"))}`;
    const volatileFavorites = new Map();

    function getFavorites(accountKey) {
        const key = storageKey(accountKey);
        if (volatileFavorites.has(key)) return new Set(volatileFavorites.get(key));
        try {
            const stored = JSON.parse(localStorage.getItem(key) || "[]");
            if (Array.isArray(stored)) return new Set(stored.filter((id) => typeof id === "string" || typeof id === "number").map(String));
        } catch { /* A full or unavailable storage area should not block group browsing. */ }
        return new Set(volatileFavorites.get(key) || []);
    }

    function toggleFavorite(groupId, accountKey) {
        const favorites = getFavorites(accountKey);
        const id = String(groupId);
        if (favorites.has(id)) favorites.delete(id);
        else favorites.add(id);
        const key = storageKey(accountKey);
        volatileFavorites.set(key, Array.from(favorites));
        try { localStorage.setItem(key, JSON.stringify(Array.from(favorites))); } catch { /* Keep this session usable. */ }
        return favorites.has(id);
    }

    function render(group, options = {}) {
        const name = nameOf(group);
        const id = String(group?.id ?? "");
        const count = Math.max(0, Number.isFinite(Number(group?.member_count)) ? Math.floor(Number(group.member_count)) : 0);
        const members = `${count} ${count === 1 ? "member" : "members"}`;
        const description = typeof group?.description === "string" && group.description.trim()
            ? group.description.trim() : "No description yet.";
        const favorite = Boolean(options.favorite);
        const style = options.surfaceStyle ? ` style="${escapeHtml(options.surfaceStyle)}"` : "";
        const favoriteLabel = `${favorite ? "Remove" : "Add"} ${name} ${favorite ? "from" : "to"} favorites`;
        return `<article class="groups-card groups-card--static${favorite ? " is-favorite" : ""}" data-group-id="${escapeHtml(id)}" data-group-name="${escapeHtml(name)}" data-group-invite="${escapeHtml(group?.invite_code || "")}" data-group-channel="${escapeHtml(group?.channel_id || "")}"${style}>
            <div class="groups-card-artwork" aria-label="${escapeHtml(name)} custom display">
                <div class="groups-card-hero">
                <div class="groups-card-banner" aria-hidden="true"></div>
                <div class="groups-card-body">
                    <div class="groups-card-icon" aria-hidden="true"></div>
                    <p class="groups-card-name">${escapeHtml(name)}</p>
                    <p class="groups-card-meta">${members}</p>
                    ${group?.permissions?.invite === false ? "" : `<button class="groups-card-invite" data-group-card-invite type="button" aria-label="Share invite to ${escapeHtml(name)}">Share invite</button>`}
                </div>
                </div>
            </div>
            <div class="groups-card-info">
                <div class="groups-card-identity">
                    <h3 class="groups-card-title">${escapeHtml(name)}</h3>
                    <button class="groups-card-favorite${favorite ? " is-active" : ""}" data-group-card-favorite type="button" aria-pressed="${favorite}" aria-label="${escapeHtml(favoriteLabel)}" title="${favorite ? "Remove from favorites" : "Add to favorites"}">
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.67 6.26.91-4.53 4.42 1.07 6.24L12 17.29l-5.6 2.95 1.07-6.24-4.53-4.42 6.26-.91Z" /></svg>
                    </button>
                </div>
                <p class="groups-card-member-count">${members}</p>
                <p class="groups-card-summary">${escapeHtml(description)}</p>
            </div>
            <footer class="groups-card-footer">
                <button class="groups-card-enter" data-group-card-enter type="button" aria-label="Open ${escapeHtml(name)}">Open group <span aria-hidden="true">&#8594;</span></button>
                ${group?.permissions?.invite === false ? "" : `<button class="groups-card-share" data-group-card-invite type="button" aria-label="Share invite to ${escapeHtml(name)}">Invite</button>`}
                ${group?.is_owner === true ? `<button class="groups-card-settings" data-group-card-settings type="button" aria-label="Settings for ${escapeHtml(name)}" title="Group settings">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9.8 3-.7 2.2-2 .9-2.1-.5L3 9l1.5 1.7v2.6L3 15l2 3.4 2.1-.5 2 .9.7 2.2h4.4l.7-2.2 2-.9 2.1.5 2-3.4-1.5-1.7v-2.6L21 9l-2-3.4-2.1.5-2-.9-.7-2.2Z" /><circle cx="12" cy="12" r="3" /></svg>
                </button>` : ""}
            </footer>
        </article>`;
    }

    function bind(root, callbacks = {}) {
        if (!root) return () => {};
        const accountKey = () => typeof callbacks.getAccountKey === "function" ? callbacks.getAccountKey() : "local";
        const onClick = (event) => {
            const target = event.target;
            if (!(target instanceof Element)) return;
            const card = target.closest(".groups-card--static");
            if (!card || !root.contains(card)) return;
            // Card whitespace and descriptions never trigger navigation.
            event.stopPropagation();
            const id = card.getAttribute("data-group-id");
            const group = typeof callbacks.getGroup === "function" ? callbacks.getGroup(id) : null;
            if (target.closest("[data-group-card-favorite]")) {
                const active = toggleFavorite(id, accountKey());
                root.querySelectorAll(".groups-card--static").forEach((entry) => {
                    if (entry.getAttribute("data-group-id") !== id) return;
                    entry.classList.toggle("is-favorite", active);
                    const button = entry.querySelector("[data-group-card-favorite]");
                    if (!button) return;
                    const name = entry.getAttribute("data-group-name") || "group";
                    button.classList.toggle("is-active", active);
                    button.setAttribute("aria-pressed", String(active));
                    button.setAttribute("aria-label", `${active ? "Remove" : "Add"} ${name} ${active ? "from" : "to"} favorites`);
                    button.title = active ? "Remove from favorites" : "Add to favorites";
                });
                callbacks.onFavoritesChange?.(getFavorites(accountKey()), { id, active });
            } else if (group && target.closest("[data-group-card-enter]")) {
                callbacks.onOpen?.(group);
            } else if (group && target.closest("[data-group-card-invite]")) {
                callbacks.onInvite?.(group);
            } else if (group?.is_owner === true && target.closest("[data-group-card-settings]")) {
                callbacks.onSettings?.(group);
            }
        };
        root.addEventListener("click", onClick, true);
        return () => root.removeEventListener("click", onClick, true);
    }

    window.omexiGroupCards = Object.freeze({
        render, bind, getFavorites, toggleFavorite,
        isFavorite: (groupId, accountKey) => getFavorites(accountKey).has(String(groupId))
    });
})();
