(() => {
    "use strict";

    const actions = {
        warn: ["warn_members", "Warn member", "Send a private warning about a server rule.", "Warning sent"],
        timeout: ["timeout_members", "Time out", "Pause their ability to post or edit messages in this server.", "Timeout applied"],
        clear_timeout: ["timeout_members", "End timeout", "Restore the messaging permissions granted by their roles.", "Timeout ended"],
        kick: ["kick_members", "Kick member", "Remove them from this server. They can return with a valid invite.", "Member kicked"],
        ban: ["ban_members", "Ban member", "Remove them and block all invites to this server until the ban is lifted.", "Member banned"],
        unban: ["ban_members", "Lift ban", "Allow them to join again with a valid invite.", "Ban lifted"]
    };
    const icons = {
        shield: "M12 3l8 3v6q0 5-8 9-8-4-8-9V6l8-3ZM9 12l2 2 4-4",
        rules: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
        members: "M3 20v-1a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v1M13 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M17 4a3.5 3.5 0 0 1 0 6.5M18 14q4 1 4 6",
        log: "M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l3 2",
        close: "M6 6l12 12M6 18 18 6",
        refresh: "M20 10A8 8 0 1 0 19 16m1-11v5h-5",
        back: "M20 12H4m7-7-7 7 7 7",
        next: "M9 5l7 7-7 7",
        warn: "M12 4a1.5 1.5 0 0 1 1.3.75L22 19a1.3 1.3 0 0 1-1.3 1.7H3.3A1.3 1.3 0 0 1 2 19l8.7-14.25A1.5 1.5 0 0 1 12 4Zm0 5v4m0 3.6v.1",
        timeout: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
        clear_timeout: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6",
        kick: "M11 4H5v16h6m-1-8h11m-5-5 5 5-5 5",
        ban: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M6 6l12 12",
        unban: "M5 12l5 5L20 6",
        search: "M16.5 10a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0m-2 5L21 21"
    };
    const icon = key => `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[key]}"/></svg>`;
    const date = timestamp => new Date(timestamp).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    const handle = member => `${member.username}#${member.discriminator}`;
    const activeTimeout = member => member.timeout_until > Date.now();
    const pages = { rules: "Rules", members: "Members", bans: "Bans", log: "History" };

    // All interpolated markup is static. Names, rules and reasons are always plain text.
    function identity(member) {
        const card = document.createElement("span");
        card.className = "mod-identity";
        card.innerHTML = `<span class="mod-avatar" aria-hidden="true"></span><span><strong></strong><small></small></span>`;
        const name = member.display_name || member.username;
        card.querySelector("strong").textContent = name;
        card.querySelector("small").textContent = handle(member);
        card.title = `${handle(member)} · ID ${member.id}`;
        const avatar = card.firstElementChild;
        avatar.textContent = [...name][0]?.toUpperCase();
        if (member.media?.avatar) window.omexiProfileMedia.paint(avatar, member.media.avatar, "avatar", { still: true });
        return card;
    }

    let current;
    function open(server, trigger, memberId = null) {
        if (current || !server) return;
        const api = window.omexiApi;
        const dialog = document.createElement("dialog");
        dialog.className = "moderation-dialog";
        if (!server.is_owner && !server.permissions?.view_mod_log &&
            !Object.values(actions).some(([permission]) => server.permissions?.[permission])) dialog.classList.add("mod-read-only");
        dialog.setAttribute("aria-labelledby", "mod-title");
        dialog.innerHTML = `
            <header class="mod-header">
                <span class="mod-symbol">${icon("shield")}</span>
                <div><h2 id="mod-title">Server rules</h2><p></p></div>
                <button type="button" data-mod-refresh aria-label="Refresh" title="Refresh">${icon("refresh")}</button>
                <button type="button" data-mod-close aria-label="Close" title="Close" autofocus>${icon("close")}</button>
            </header>
            <nav class="mod-nav" aria-label="Server moderation" hidden>
                ${Object.entries(pages).map(([id, title]) => `<button type="button" data-mod-page="${id}">${icon(id === "bans" ? "ban" : id)}${title}</button>`).join("")}
            </nav>
            <div class="mod-feedback" role="status"></div>
            <div class="mod-error" role="alert"></div>
            <div class="mod-body">
                <section class="mod-rules" hidden>
                    <div class="mod-notice" hidden></div>
                    <div data-mod-reader dir="auto"></div>
                    <div class="mod-rule-editor" hidden>
                        <label for="mod-rules-text">Server rules</label>
                        <p id="mod-rules-copy">Every member can read these rules. Only the server owner can change them.</p>
                        <textarea id="mod-rules-text" data-mod-rules maxlength="4000" rows="10"
                            aria-describedby="mod-rules-copy" dir="auto" placeholder="Write the rules for this server here…"></textarea>
                        <small data-mod-count></small>
                    </div>
                </section>
                <section class="mod-directory" hidden>
                    <div class="mod-directory-head">
                        <h3></h3><p></p>
                        <div class="mod-filter">
                            ${icon("search")}
                            <input type="text" data-mod-search aria-label="Find a member" placeholder="Search by name or user ID" maxlength="80" autocomplete="off">
                            <button type="button" data-mod-clear aria-label="Clear search" hidden>${icon("close")}</button>
                        </div>
                    </div>
                    <div class="mod-scroll">
                        <div class="mod-items"></div>
                        <p data-mod-empty role="status"></p>
                        <button type="button" data-mod-more hidden>Load more</button>
                    </div>
                </section>
                <section class="mod-detail" hidden>
                    <button type="button" data-mod-back>${icon("back")} Members</button>
                    <div class="mod-subject"></div>
                    <div class="mod-actions"></div>
                </section>
            </div>
            <footer class="mod-footer" hidden>
                <strong>Unsaved rules</strong>
                <button type="button" data-mod-discard>Discard</button>
                <button type="button" class="mod-primary" data-mod-save>Save changes</button>
            </footer>`;
        const find = selector => dialog.querySelector(selector);
        const navigation = find("nav");
        const buttons = [...navigation.children];
        const rules = find(".mod-rules");
        const reader = find("[data-mod-reader]");
        const editor = find("[data-mod-rules]");
        const directory = find(".mod-directory");
        const detail = find(".mod-detail");
        const items = find(".mod-items");
        const empty = find("[data-mod-empty]");
        const search = find("[data-mod-search]");
        const clear = find("[data-mod-clear]");
        const more = find("[data-mod-more]");
        const back = find("[data-mod-back]");
        const feedback = find(".mod-feedback");
        const error = find(".mod-error");
        const refreshButton = find("[data-mod-refresh]");
        let info, cursor, confirmBox, selected, timer;
        let loading = 0, listing = 0;
        let page = memberId ? "members" : "rules";
        let saving = false;
        let pendingRefresh = false;
        const permits = permission => info.is_owner || info.permissions[permission];
        const eligible = member => !member.is_owner && (info.is_owner || info.priority > member.priority);
        const dirty = () => info?.is_owner && info.rules !== editor.value;

        function syncDraft() {
            find("[data-mod-count]").textContent = `${editor.value.length.toLocaleString()} / 4,000`;
            find(".mod-footer").hidden = !dirty() || page !== "rules";
            buttons[0].toggleAttribute("data-modified", Boolean(dirty()));
        }

        function message(text = "", issue = false) {
            feedback.textContent = issue ? "" : text;
            error.textContent = issue ? text : "";
        }

        function close() {
            if (current?.close !== close) return;
            loading++;
            listing++;
            clearTimeout(timer);
            confirmBox?.close();
            dialog.close();
            // A background desktop window may defer the native close event until
            // its next paint. Release this server's dialog immediately.
            dialog.remove();
            current = null;
            if (trigger?.isConnected) trigger.focus({ preventScroll: true });
        }

        function requestClose() {
            if (saving) return;
            if (!dirty()) return close();
            promptAction("discard");
        }

        function showMember(member) {
            selected = member;
            message();
            directory.hidden = true;
            detail.hidden = false;
            detail.scrollTop = 0;
            const subject = find(".mod-subject");
            subject.replaceChildren(identity(member));
            const summary = document.createElement("small");
            summary.textContent = `ID ${member.id} · Priority ${member.priority}`;
            subject.append(summary);
            const list = find(".mod-actions");
            list.replaceChildren();
            if (activeTimeout(member)) {
                const note = document.createElement("p");
                note.className = "mod-notice";
                note.textContent = `Timed out until ${date(member.timeout_until)}.`;
                if (permits("timeout_members") && !member.can_clear_timeout) note.textContent += " Your role cannot change this timeout.";
                list.append(note);
            }
            if (!eligible(member)) {
                const note = document.createElement("p");
                note.textContent = "You can only take action on members below your highest role.";
                list.append(note);
            } else {
                for (const [key, [permission, title, copy]] of Object.entries(actions)) {
                    if (!permits(permission) || key === "unban") continue;
                    if (key === "clear_timeout" && !activeTimeout(member)) continue;
                    if (permission === "timeout_members" && activeTimeout(member) && !member.can_clear_timeout) continue;
                    const button = document.createElement("button");
                    button.type = "button";
                    button.dataset.modAction = key;
                    const label = key === "timeout" && activeTimeout(member) ? "Change timeout" : title;
                    button.innerHTML = `${icon(key)}<span><strong>${label}</strong><small>${copy}</small></span>${icon("next")}`;
                    button.addEventListener("click", () => promptAction(key, member));
                    list.append(button);
                }
            }
            back.focus({ preventScroll: true });
        }

        function memberRow(member) {
            const row = document.createElement("button");
            row.type = "button";
            row.dataset.modMember = member.id;
            row.disabled = !eligible(member);
            row.append(identity(member));
            const label = document.createElement("small");
            label.textContent = member.is_owner ? "Owner" : row.disabled ? "Protected" : activeTimeout(member) ? "Timed out" : "Manage";
            if (activeTimeout(member)) label.title = `Until ${date(member.timeout_until)}`;
            if (!row.disabled) label.insertAdjacentHTML("beforeend", icon("next"));
            row.append(label);
            row.addEventListener("click", () => showMember(member));
            return row;
        }

        function entryRow(entry) {
            const row = document.createElement("div");
            row.className = "mod-entry";
            const name = actions[entry.action]?.[3] || "Rules updated";
            row.innerHTML = `<span class="mod-symbol">${icon(actions[entry.action] ? entry.action : "rules")}</span>
                <div><strong></strong><small></small><p dir="auto"></p></div>`;
            row.querySelector("strong").textContent = [name, entry.username].filter(Boolean).join(" · ");
            row.querySelector("small").textContent = [entry.actor_name, date(entry.created_at),
                entry.until ? `Until ${date(entry.until)}` : ""].filter(Boolean).join(" · ");
            row.querySelector("p").textContent = entry.reason || "";
            if (page === "bans") {
                const button = document.createElement("button");
                button.type = "button";
                button.textContent = "Lift ban";
                button.dataset.modAction = "unban";
                button.disabled = !entry.can_unban;
                if (button.disabled) button.title = "Your role cannot lift this ban.";
                button.addEventListener("click", () => promptAction("unban", entry));
                row.append(button);
            }
            return row;
        }

        async function list({ append = false, target = null } = {}) {
            const request = ++listing;
            if (!append) {
                items.replaceChildren();
                find(".mod-scroll").scrollTop = 0;
                cursor = null;
            }
            more.hidden = true;
            empty.textContent = "Loading…";
            try {
                const members = page === "members";
                const result = members
                    ? await api.getServerMembers(server.id, cursor || 0, target ? String(target) : search.value.trim())
                    : await api.getModerationEntries(server.id, page, cursor);
                if (request !== listing) return;
                const rows = members ? result.members : result.entries;
                if (target) {
                    const match = rows.find(person => person.id === Number(target));
                    if (match) showMember(match);
                    else message("This member has left the server.", true);
                    return list();
                }
                items.append(...rows.map(members ? memberRow : entryRow));
                cursor = result.next_cursor;
                more.hidden = !cursor;
                more.textContent = "Load more";
                empty.textContent = items.childElementCount ? "" : members ? "No matching members."
                    : page === "bans" ? "No active bans." : "No moderation actions yet.";
            } catch (reason) {
                if (request !== listing) return;
                empty.textContent = reason.message || "Could not load this list.";
                more.hidden = false;
                more.textContent = "Try again";
            }
        }

        function showPage(next, target = null) {
            clearTimeout(timer);
            listing++;
            page = next;
            selected = null;
            for (const button of buttons) {
                if (button.dataset.modPage === page) button.setAttribute("aria-current", "page");
                else button.removeAttribute("aria-current");
            }
            rules.hidden = page !== "rules";
            directory.hidden = page === "rules";
            detail.hidden = true;
            syncDraft();
            if (!rules.hidden) {
                rules.scrollTop = 0;
                return;
            }
            find(".mod-directory-head h3").textContent = { members: "Members", bans: "Active bans", log: "Moderation history" }[page];
            find(".mod-directory-head p").textContent = {
                members: info.is_owner ? "Select a member to review the actions available in this server."
                    : "You can moderate members below your highest role.",
                bans: "Lifting a ban allows the member to return with a new or existing invite.",
                log: "Actions taken in this server, newest first."
            }[page];
            find(".mod-filter").hidden = page !== "members";
            void list({ target });
        }

        async function refresh() {
            if (!dialog.open || saving) return;
            if (confirmBox) {
                // A permission or roster update must not dismiss an in-progress confirmation.
                pendingRefresh = true;
                return;
            }
            pendingRefresh = false;
            const version = ++loading;
            refreshButton.disabled = true;
            if (!info) message("Loading server rules…");
            try {
                const result = await api.getModeration(server.id);
                if (version !== loading) return;
                if (confirmBox) {
                    pendingRefresh = true;
                    return;
                }
                const keep = dirty() && result.is_owner;
                if (!info || error.textContent) message();
                info = result;
                const allowed = {
                    rules: true,
                    members: Object.values(actions).some(([permission]) => permits(permission)),
                    bans: permits("ban_members"),
                    log: permits("view_mod_log")
                };
                for (const button of buttons) button.hidden = !allowed[button.dataset.modPage];
                navigation.hidden = !allowed.members && !allowed.log;
                dialog.classList.toggle("mod-read-only", navigation.hidden);
                find("h2").textContent = navigation.hidden ? "Server rules" : "Rules & moderation";
                if (!keep) editor.value = info.is_owner ? info.rules : "";
                reader.hidden = info.is_owner;
                reader.textContent = info.rules || "The owner hasn’t published any rules for this server yet.";
                find(".mod-rule-editor").hidden = !info.is_owner;
                const notice = rules.querySelector(".mod-notice");
                notice.hidden = !activeTimeout(info);
                if (!notice.hidden) notice.textContent = `You’re timed out in this server until ${date(info.timeout_until)}.`;
                if (page === "rules" && keep) syncDraft();
                else showPage(allowed[page] ? page : "rules", selected?.id || memberId);
                memberId = null;
            } catch (reason) {
                if (version !== loading) return;
                message(reason.message || "Could not load these settings. Try refreshing.", true);
            } finally {
                if (version === loading) refreshButton.disabled = false;
            }
        }

        // The confirmation is a second native dialog. Escape goes back to the selected member.
        function promptAction(key, person) {
            if (confirmBox || saving) return;
            const discard = key === "discard";
            const [, title, description] = discard
                ? [null, "Discard changes?", "Your unpublished changes to the server rules will be lost."]
                : actions[key];
            const warning = key === "warn";
            const isTimeout = key === "timeout";
            const summary = warning || isTimeout ? "Visible to this member and people with access to history."
                : key === "ban" ? "Visible in the ban list and moderation history." : "Visible in moderation history.";
            const box = document.createElement("dialog");
            confirmBox = box;
            box.className = "mod-confirm";
            box.setAttribute("aria-labelledby", "mod-confirm-title");
            box.setAttribute("aria-describedby", "mod-confirm-copy");
            box.innerHTML = `<form>
                <h2 id="mod-confirm-title">${title}</h2>
                <p id="mod-confirm-copy">${description}</p>
                ${isTimeout ? `<label for="mod-duration">Duration</label>
                    <select id="mod-duration" data-mod-duration>
                        <option value="1">1 minute</option><option value="5">5 minutes</option>
                        <option value="10" selected>10 minutes</option><option value="30">30 minutes</option>
                        <option value="60">1 hour</option><option value="360">6 hours</option>
                        <option value="1440">1 day</option><option value="10080">7 days</option><option value="40320">28 days</option>
                    </select>` : ""}
                ${discard ? "" : `<label for="mod-reason">${warning ? "Warning message" : "Reason (optional)"}</label>
                    <textarea id="mod-reason" data-mod-reason rows="3" maxlength="500" aria-describedby="mod-visibility"
                        ${warning ? "required autofocus" : ""}></textarea>
                    <small id="mod-visibility">${summary}</small>`}
                <div class="mod-error" role="alert"></div>
                <footer class="mod-footer">
                    <button type="button" data-mod-cancel ${warning ? "" : "autofocus"}>Cancel</button>
                    <button type="submit" class="${["ban", "kick", "discard"].includes(key) ? "mod-danger" : "mod-primary"}"
                        data-mod-confirm>${discard ? "Discard" : title}</button>
                </footer>
            </form>`;
            if (person) {
                const identity = document.createElement("strong");
                identity.textContent = `${key === "unban" ? person.username : handle(person)} · ${server.name}`;
                box.querySelector("h2").after(identity);
            }
            const form = box.querySelector("form");
            const input = box.querySelector("textarea");
            const submit = box.querySelector("[data-mod-confirm]");
            const check = () => { submit.disabled = warning && !input.value.trim(); };
            input?.addEventListener("input", check);
            check();
            function dismiss() {
                if (confirmBox !== box) return;
                confirmBox = null;
                box.close();
                box.remove();
                if (pendingRefresh) queueMicrotask(refresh);
            }
            box.querySelector("[data-mod-cancel]").addEventListener("click", dismiss);
            box.addEventListener("keydown", event => event.stopPropagation());
            box.addEventListener("cancel", event => {
                event.preventDefault();
                if (!saving) dismiss();
            });
            box.addEventListener("close", dismiss);
            form.addEventListener("submit", async event => {
                event.preventDefault();
                if (saving || submit.disabled) return;
                if (discard) return close();
                saving = form.inert = true;
                const payload = { action: key, user_id: key === "unban" ? person.user_id : person.id, reason: input.value.trim() };
                if (isTimeout) payload.duration_minutes = Number(box.querySelector("select").value);
                const alert = box.querySelector(".mod-error");
                alert.textContent = "";
                try {
                    await api.moderateMember(server.id, payload);
                    if (!dialog.open) return;
                    dismiss();
                    message(actions[key][3] + ".");
                    showPage(page);
                    find('[aria-current="page"]')?.focus();
                } catch (reason) {
                    alert.textContent = reason.message || "Could not apply this action. Please try again.";
                } finally {
                    saving = form.inert = false;
                }
            });
            dialog.append(box);
            box.showModal();
        }

        async function saveRules() {
            if (saving || !dirty()) return;
            saving = dialog.inert = true;
            loading++;
            refreshButton.disabled = false;
            message();
            try {
                const result = await api.updateServerRules(server.id, editor.value);
                if (!dialog.open) return;
                info.rules = editor.value = result.rules;
                syncDraft();
                message("Server rules saved.");
            } catch (reason) {
                message(reason.message || "Could not save the rules. Please try again.", true);
            } finally {
                saving = dialog.inert = false;
                if (dialog.open) editor.focus();
            }
        }

        function filter() {
            clear.hidden = !search.value;
            listing++;
            items.replaceChildren();
            more.hidden = true;
            empty.textContent = "Searching…";
            clearTimeout(timer);
            timer = setTimeout(() => void list(), 200);
        }

        find(".mod-header p").textContent = server.name;
        for (const button of buttons) button.addEventListener("click", () => {
            message();
            showPage(button.dataset.modPage);
        });
        editor.addEventListener("input", () => { message(); syncDraft(); });
        find("[data-mod-save]").addEventListener("click", saveRules);
        find("[data-mod-discard]").addEventListener("click", () => {
            editor.value = info.rules;
            editor.focus();
            message();
            syncDraft();
        });
        more.addEventListener("click", () => void list({ append: true }));
        search.addEventListener("input", filter);
        clear.addEventListener("click", () => {
            search.value = "";
            search.focus();
            filter();
        });
        back.addEventListener("click", () => {
            detail.hidden = true;
            directory.hidden = false;
            const row = find(`[data-mod-member="${selected.id}"]`);
            selected = null;
            (row && !row.disabled ? row : search).focus();
        });
        refreshButton.addEventListener("click", refresh);
        find("[data-mod-close]").addEventListener("click", requestClose);
        dialog.addEventListener("keydown", event => event.stopPropagation());
        dialog.addEventListener("cancel", event => {
            event.preventDefault();
            if (selected) back.click();
            else requestClose();
        });
        dialog.addEventListener("close", close);
        document.body.append(dialog);
        current = { id: server.id, close, refresh };
        dialog.showModal();
        void refresh();
    }

    window.omexiServerModeration = Object.freeze({
        open,
        close: () => current?.close(),
        refresh: serverId => { if (current && (!serverId || current.id === serverId)) void current.refresh(); }
    });
})();
