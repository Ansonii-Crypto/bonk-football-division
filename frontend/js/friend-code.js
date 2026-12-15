(() => {
    "use strict";

    function bindRedemption({ api, openSettings, onAdded }) {
        const composer = document.querySelector("[data-friend-request-composer]");
        const modes = composer.querySelectorAll("[data-friend-add-mode]");
        const request = composer.querySelector("[data-friend-request-form]");
        const suggestions = composer.querySelector(".friends-request-suggestions");
        const redeem = composer.querySelector("[data-friend-code-redeem]");
        const input = redeem.querySelector("input");
        const submit = redeem.querySelector("[type=submit]");
        const helper = redeem.querySelector("[role=status]");
        const hint = helper.textContent;
        const feedback = (message, tone = "") => {
            helper.textContent = message;
            helper.classList.toggle("is-error", tone === "error");
            helper.classList.toggle("is-success", tone === "success");
        };
        function select(mode) {
            modes.forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.friendAddMode === mode)));
            request.hidden = suggestions.hidden = mode === "code";
            redeem.hidden = mode !== "code";
            if (!composer.hidden) (redeem.hidden ? request.querySelector("input") : input).focus();
        }
        modes.forEach((button) => button.addEventListener("click", () => select(button.dataset.friendAddMode)));
        input.addEventListener("input", () => feedback(hint));
        redeem.querySelector("[data-friend-code-manage]").addEventListener("click", openSettings);
        redeem.addEventListener("submit", async (event) => {
            event.preventDefault();
            if (submit.disabled) return;
            submit.disabled = input.readOnly = true;
            try {
                const { friend, added } = await api.redeemFriendCode(input.value.trim());
                const name = friend.username + "#" + friend.discriminator;
                feedback(added ? "You’re now friends with " + name + "." : "You’re already friends with " + name + ".", "success");
                input.value = "";
                void onAdded();
            } catch (error) {
                feedback(error.message, "error");
            } finally {
                submit.disabled = input.readOnly = false;
            }
        });
        return () => {
            input.value = "";
            feedback(hint);
            select("request");
        };
    }

    function mount(options) {
        const { api } = options;
        const resetComposer = bindRedemption(options);
        const panel = document.querySelector("[data-user-settings-modal]");
        const pages = panel.querySelectorAll("[data-user-settings-panel='friend-code'],[data-user-settings-panel='blocked']");
        const retryButtons = panel.querySelectorAll("[data-friend-code-retry]");
        const field = (name) => panel.querySelector("[data-friend-code-" + name + "]");
        const value = field("value");
        const search = field("search");
        const clearSearch = field("clear");
        const results = field("results");
        const state = field("state");
        const feedback = panel.querySelectorAll("[data-friend-code-feedback]");
        let code = null;
        let blocked = [];
        let visible = false;
        let saving = false;
        let revision = 0;
        let searchTimer;
        let searchRequest;
        let confirmation = null;

        function status(message, error = false, page = visible) {
            for (const note of feedback) {
                if (page && note.closest("[data-user-settings-panel]").dataset.userSettingsPanel !== page) continue;
                note.textContent = message;
                note.toggleAttribute("data-error", error);
            }
        }

        function confirm(action) {
            confirmation = action;
            field("confirm").hidden = !action;
            field("replace").hidden = field("disable").hidden = !code || Boolean(action);
            if (action) {
                field("accept").textContent = action === "disable" ? "Turn off code" : "Replace code";
                field("cancel").focus();
            }
        }

        function textNode(tag, className, text) {
            const element = document.createElement(tag);
            element.className = className;
            element.textContent = text;
            return element;
        }

        function personRow(user, block) {
            const row = document.createElement("div");
            row.className = "friend-code-row";
            const handle = user.username && user.username + "#" + user.discriminator;
            const label = user.display_name || handle || "User ID " + user.id;
            const identity = textNode("div", "friend-code-person", "");
            identity.append(textNode("span", "user-settings-label", label));
            if (handle) identity.append(textNode("span", "user-settings-copy", (label === handle ? "" : handle + " · ") + "ID " + user.id));
            const button = textNode("button", "user-settings-media-button", block ? "Block" : "Unblock");
            button.type = "button";
            button.setAttribute("aria-label", button.textContent + " " + (handle || label));
            button.addEventListener("click", () => changeBlock(user.id, block));
            row.append(identity, button);
            return row;
        }

        function filterPeople() {
            clearTimeout(searchTimer);
            searchRequest?.abort();
            clearSearch.hidden = !search.value;
            const query = search.value.trim();
            results.replaceChildren();
            const matches = blocked.filter((user) => !query || String(user.id) === query ||
                [user.username && user.username + "#" + user.discriminator, user.display_name]
                    .some((name) => name?.toLowerCase().includes(query.toLowerCase())));
            field("blocks").replaceChildren(...matches.map((user) => personRow(user, false)));
            if (!blocked.length && !query) field("blocks").append(textNode("p", "user-settings-copy", "No blocked users."));
            const numeric = /^[1-9]\d*$/.test(query);
            field("block-id").hidden = !numeric;
            if (!query) return;
            if (numeric && blocked.some((user) => String(user.id) === query)) {
                field("block-id").hidden = true;
                results.append(textNode("p", "user-settings-copy", "This ID is already blocked."));
                return;
            }
            const request = new AbortController();
            searchRequest = request;
            searchTimer = setTimeout(async () => {
                try {
                    const { people } = await api.searchFriendCodePeople(query, request.signal);
                    if (request.signal.aborted) return;
                    if (people.length) results.replaceChildren(...people.map((user) => personRow(user, true)));
                    else if (!numeric && !matches.length) results.append(textNode("p", "user-settings-copy", "No matches. You can also paste a numeric user ID."));
                } catch (error) {
                    if (!request.signal.aborted) status(error.message, true, "blocked");
                }
            }, 220);
        }

        async function refresh() {
            if (!visible) return;
            const current = ++revision;
            try {
                const data = await api.getFriendCode();
                if (current !== revision) return;
                if (code !== data.code) confirm(null);
                code = data.code;
                blocked = data.blocked;
                value.value = code || "";
                state.textContent = code ? "Active" : "Off";
                state.toggleAttribute("data-active", Boolean(code));
                field("active").hidden = !code;
                field("create").hidden = Boolean(code);
                field("replace").hidden = field("disable").hidden = !code || Boolean(confirmation);
                if (!retryButtons[0].hidden) status("", false, false);
                retryButtons.forEach(button => { button.hidden = true; });
                search.disabled = false;
                filterPeople();
            } catch (error) {
                if (current !== revision) return;
                state.textContent = "Unavailable";
                state.removeAttribute("data-active");
                confirm(null);
                retryButtons.forEach(button => { button.hidden = false; });
                field("active").hidden = field("create").hidden = field("replace").hidden = field("disable").hidden = true;
                status(error.message, true, false);
            }
        }

        async function change(operation, message) {
            if (saving) return;
            const origin = visible;
            search.readOnly = saving = true;
            pages.forEach(page => page.setAttribute("aria-busy", "true"));
            const buttons = Array.from(pages).flatMap(page => Array.from(page.querySelectorAll("button")));
            buttons.forEach((button) => { button.disabled = true; });
            status("");
            try {
                await operation();
                status(message, false, origin);
                search.value = "";
            } catch (error) {
                status(error.message, true, origin);
            } finally {
                confirm(null);
                await refresh();
                buttons.forEach((button) => { button.disabled = false; });
                pages.forEach(page => page.removeAttribute("aria-busy"));
                search.readOnly = saving = false;
            }
        }

        const changeBlock = (id, block) => change(() => api.setFriendCodeBlock(id, block),
            block ? "User blocked from using your code." : "User unblocked.");
        const changeCode = (disable) => change(() => api.changeFriendCode(code, disable),
            disable ? "Friend code turned off." : "Your new code is ready to share.");
        retryButtons.forEach(button => button.addEventListener("click", () => { status(""); void refresh(); }));
        field("create").addEventListener("click", () => changeCode(false));
        field("replace").addEventListener("click", () => confirm("replace"));
        field("disable").addEventListener("click", () => confirm("disable"));
        field("accept").addEventListener("click", () => changeCode(confirmation === "disable"));
        field("cancel").addEventListener("click", () => { const action = confirmation; confirm(null); field(action).focus(); });
        field("copy").addEventListener("click", async () => {
            if (await window.omexiCopyToClipboard(code)) status("Friend code copied.", false, "friend-code");
            else if (visible === "friend-code") { value.select(); status("Copy the selected code manually.", true); }
        });
        search.addEventListener("input", () => { status(""); filterPeople(); });
        clearSearch.addEventListener("click", () => {
            search.value = "";
            search.dispatchEvent(new Event("input", { bubbles: true }));
            search.focus();
        });
        search.addEventListener("keydown", (event) => {
            if (event.key !== "Escape" || event.isComposing || !search.value || search.readOnly) return;
            event.preventDefault();
            event.stopPropagation();
            clearSearch.click();
        });
        field("block-form").addEventListener("submit", (event) => {
            event.preventDefault();
            if (!field("block-id").hidden) changeBlock(search.value.trim(), true);
            else (results.querySelector("button") || field("blocks").querySelector("button"))?.focus();
        });

        function setVisible(next) {
            if (visible === next) return;
            if (visible && next) {
                // Both pages share one request, but confirmations belong to the page that opened them.
                if (confirmation) confirm(null);
                visible = next;
                if (retryButtons[0].hidden) status("");
                return;
            }
            visible = next;
            ++revision;
            status("");
            if (visible) return void refresh();
            code = null;
            blocked = [];
            confirm(null);
            search.value = value.value = "";
            search.disabled = true;
            filterPeople();
            state.textContent = "Loading…";
            state.removeAttribute("data-active");
            field("active").hidden = field("create").hidden = true;
            retryButtons.forEach(button => { button.hidden = true; });
            field("blocks").replaceChildren();
        }
        return { resetComposer, setVisible, sync: () => { if (!saving) void refresh(); } };
    }

    window.omexiFriendCode = { mount };
})();
