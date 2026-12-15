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
        rules: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
        close: "M6 6l12 12M6 18 18 6",
        back: "M20 12H4m7-7-7 7 7 7",
        next: "M9 5l7 7-7 7",
        warn: "M12 4a1.5 1.5 0 0 1 1.3.75L22 19a1.3 1.3 0 0 1-1.3 1.7H3.3A1.3 1.3 0 0 1 2 19l8.7-14.25A1.5 1.5 0 0 1 12 4Zm0 5v4m0 3.6v.1",
        timeout: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
        clear_timeout: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6",
        kick: "M11 4H5v16h6m-1-8h11m-5-5 5 5-5 5",
        ban: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M6 6l12 12",
        unban: "M5 12l5 5L20 6",
        filters: "M3 7h5m4 0h9M3 17h9m4 0h5M8 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0m4 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
        search: "M16.5 10a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0m-2 5L21 21"
    };
    const icon = key => `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[key]}"/></svg>`;
    const date = timestamp => new Date(timestamp).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    const joinedDate = new Intl.DateTimeFormat([], { dateStyle: "medium" });
    function localMidnight(value, nextDay = false) {
        const [year, month, day] = value.split("-").map(Number);
        // Moving the calendar date also handles local days with 23 or 25 hours.
        return Math.max(0, new Date(year, month - 1, day + Number(nextDay)).getTime());
    }
    const handle = member => `${member.username}#${member.discriminator}`;
    const activeTimeout = member => member.timeout_until > Date.now();
    function pages(server) {
        const result = ["rules"];
        const allowed = key => server.is_owner || server.permissions?.[key];
        if (Object.values(actions).some(([permission]) => allowed(permission))) result.push("members");
        if (allowed("ban_members")) result.push("bans");
        if (allowed("view_mod_log")) result.push("log");
        return result;
    }

    // Interpolated markup is static. Names and moderation reasons stay plain text.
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

    function mount(container, server, onRulesSaved) {
        const api = window.omexiApi;
        const panel = document.createElement("div");
        panel.className = "mod-panel";
        panel.innerHTML = `
            <div class="mod-feedback" role="status"></div>
            <div class="mod-error" role="alert"></div>
            <button type="button" data-mod-retry hidden>Try again</button>
            <div class="mod-body">
                <section class="mod-rules" hidden>
                    <div class="mod-notice" hidden></div>
                    <div data-mod-reader dir="auto"></div>
                    <div class="mod-rule-editor" hidden></div>
                </section>
                <section class="mod-directory" hidden>
                    <div class="mod-directory-head">
                        <div class="mod-directory-title">
                            <h3></h3><span data-mod-total role="status"></span>
                            <button type="button" data-mod-reset hidden>Reset all</button>
                        </div>
                        <p></p>
                        <div class="mod-member-tools" hidden>
                            <div class="mod-filter">
                                ${icon("search")}
                                <input type="text" data-mod-search aria-label="Find a member" placeholder="Search by name or user ID" maxlength="80" autocomplete="off">
                                <button type="button" data-mod-clear aria-label="Clear search" hidden>${icon("close")}</button>
                            </div>
                            <select data-mod-sort aria-label="Sort members">
                                <option value="joined_desc">Latest join date</option>
                                <option value="joined_asc">Earliest join date</option>
                                <option value="messages_desc">Most messages</option>
                                <option value="messages_asc">Fewest messages</option>
                            </select>
                            <button type="button" data-mod-filters-toggle aria-expanded="false" aria-controls="mod-member-filters">
                                ${icon("filters")}<span>Filters</span>
                            </button>
                            <div id="mod-member-filters" data-mod-filters hidden>
                                <label>Role<select data-mod-filter="role_id"><option value="">All roles</option></select></label>
                                <label>Joined from<input type="date" data-mod-filter="joined_from" min="1970-01-01" max="9999-12-31"></label>
                                <label>Joined through<input type="date" data-mod-filter="joined_before" min="1970-01-01" max="9999-12-31"></label>
                                <label>Min messages<input type="number" data-mod-filter="min_messages" min="0" max="9007199254740991" inputmode="numeric" placeholder="0"></label>
                                <label>Max messages<input type="number" data-mod-filter="max_messages" min="0" max="9007199254740991" inputmode="numeric" placeholder="Any"></label>
                            </div>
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
        container.replaceChildren(panel);
        const find = selector => panel.querySelector(selector);
        const rules = find(".mod-rules");
        const reader = find("[data-mod-reader]");
        const ruleEditor = window.omexiServerRules.mount(find(".mod-rule-editor"), server.id);
        const directory = find(".mod-directory");
        const detail = find(".mod-detail");
        const items = find(".mod-items");
        const empty = find("[data-mod-empty]");
        const search = find("[data-mod-search]");
        const clear = find("[data-mod-clear]");
        const sort = find("[data-mod-sort]");
        const filters = find("[data-mod-filters]");
        const toggle = find("[data-mod-filters-toggle]");
        const reset = find("[data-mod-reset]");
        const total = find("[data-mod-total]");
        const fields = [...filters.querySelectorAll("[data-mod-filter]")];
        const role = find('[data-mod-filter="role_id"]');
        const more = find("[data-mod-more]");
        const back = find("[data-mod-back]");
        const feedback = find(".mod-feedback");
        const error = find(".mod-error");
        const retry = find("[data-mod-retry]");
        let info, cursor, confirmBox, selected, timer, page, memberId;
        let loading = 0, listing = 0;
        let destroyed = false;
        let saving = false;
        let pendingRefresh = false;
        const permits = permission => info.is_owner || info.permissions[permission];
        const eligible = member => !member.is_owner && (info.is_owner || info.priority > member.priority);
        const dirty = () => Boolean(info?.is_owner && ruleEditor.dirty());
        const busy = () => saving || Boolean(confirmBox);

        function syncDraft() {
            find("[data-mod-save]").disabled = !ruleEditor.sync();
            find(".mod-footer").hidden = !dirty() || page !== "rules";
            if (panel.hasAttribute("data-modified") !== dirty()) {
                panel.toggleAttribute("data-modified", dirty());
                container.dispatchEvent(new Event("input", { bubbles: true }));
            }
        }

        function message(text = "", issue = false) {
            feedback.textContent = issue ? "" : text;
            error.textContent = issue ? text : "";
        }

        function destroy() {
            destroyed = true;
            window.omexiRuleFormat.clear(reader);
            ruleEditor.destroy();
            loading++;
            listing++;
            clearTimeout(timer);
            confirmBox?.close();
            confirmBox = null;
            panel.remove();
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
            if (!container.hidden) back.focus({ preventScroll: true });
        }

        function memberRow(member) {
            const row = document.createElement("button");
            row.type = "button";
            row.dataset.modMember = member.id;
            row.disabled = !eligible(member);
            row.append(identity(member));
            // Show the matching role even when it isn't this member's highest role.
            const roles = document.createElement("span");
            roles.className = "mod-member-roles";
            const match = member.roles.find(item => String(item.id) === role.value) || member.roles[0];
            const badge = document.createElement("span");
            badge.textContent = match?.name || "Everyone";
            roles.append(badge);
            roles.title = member.roles.map(item => item.name).join(", ");
            if (member.roles.length > 1) roles.append(`+${member.roles.length - 1}`);
            const stats = document.createElement("span");
            stats.className = "mod-member-stats";
            stats.innerHTML = "<small></small><small></small>";
            stats.firstElementChild.textContent = `Joined ${joinedDate.format(member.joined_at)}`;
            stats.firstElementChild.title = date(member.joined_at);
            stats.lastElementChild.textContent = `${member.message_count.toLocaleString()} ${member.message_count === 1 ? "message" : "messages"}`;
            row.append(roles, stats);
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

        function memberQuery() {
            const params = { sort: sort.value };
            if (search.value.trim()) params.q = search.value.trim();
            if (cursor) params.after = cursor;
            for (const field of fields) {
                if (!field.validity.valid) {
                    throw new Error(field.type === "date" ? "Enter a valid join date." : "Use whole message counts of zero or more.");
                }
                if (!field.value) continue;
                const key = field.dataset.modFilter;
                params[key] = field.type === "date" ? localMidnight(field.value, key === "joined_before") : Number(field.value);
            }
            if (params.joined_from >= params.joined_before) throw new Error("The first join date must be on or before the last date.");
            if (params.min_messages > params.max_messages) throw new Error("The minimum message count cannot exceed the maximum.");
            return params;
        }

        function updateRoleOptions(roles) {
            // Leave the select alone if a search completes while it is open.
            if (role.options.length === roles.length + 2 && roles.every((item, index) => {
                const option = role.options[index + 2];
                return option.value === String(item.id) && option.text === item.name;
            })) return;
            const selectedId = role.value;
            role.replaceChildren(new Option("All roles", ""), new Option("No extra roles", "0"),
                ...roles.map(item => new Option(item.name, item.id)));
            role.value = selectedId;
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
            const members = page === "members";
            let query;
            try {
                if (members) query = target ? { q: String(target) } : memberQuery();
                const result = members
                    ? await api.getModerationMembers(server.id, query)
                    : await api.getModerationEntries(server.id, page, cursor);
                if (request !== listing) return;
                const rows = members ? result.members : result.entries;
                if (target) {
                    const match = rows.find(person => person.id === Number(target));
                    if (match) showMember(match);
                    else message("This member has left the server.", true);
                    return list();
                }
                if (members) {
                    if (!append) updateRoleOptions(result.roles);
                    const { member_count, matched_count } = result;
                    total.textContent = matched_count === member_count ? member_count.toLocaleString()
                        : `${matched_count.toLocaleString()} of ${member_count.toLocaleString()}`;
                }
                items.append(...rows.map(members ? memberRow : entryRow));
                cursor = result.next_cursor;
                more.hidden = !cursor;
                more.textContent = "Load more";
                empty.textContent = items.childElementCount ? "" : members ? "No matching members."
                    : page === "bans" ? "No active bans." : "No moderation actions yet.";
            } catch (reason) {
                if (request !== listing) return;
                if (reason.status === 404 && query?.role_id) {
                    // A role can disappear while the owner is editing another tab.
                    role.value = "";
                    filter();
                    return;
                }
                empty.textContent = reason.message || "Could not load this list.";
                if (members && !query) return; // Fix invalid ranges in the filter fields.
                more.hidden = false;
                more.textContent = "Try again";
            }
        }

        function showPage(next, target = null) {
            clearTimeout(timer);
            listing++;
            page = next;
            selected = null;
            items.replaceChildren();
            find(".mod-actions").replaceChildren();
            find(".mod-subject").replaceChildren();
            rules.hidden = page !== "rules";
            directory.hidden = page === "rules";
            detail.hidden = true;
            directory.scrollTop = 0;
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
            total.textContent = "";
            reset.hidden = page !== "members" || !hasFilters();
            find(".mod-member-tools").hidden = page !== "members";
            void list({ target });
        }

        function show(next, target = null) {
            if (destroyed || busy()) return;
            page = next;
            memberId = next === "members" ? target : null;
            selected = null;
            message();
            if (!info || pendingRefresh || !pages(info).includes(page)) return refresh();
            showPage(page, memberId);
            memberId = null;
        }

        async function refresh() {
            if (destroyed || saving || !page) return;
            if (confirmBox) {
                // A permission or roster update must not dismiss an in-progress confirmation.
                pendingRefresh = true;
                return;
            }
            pendingRefresh = false;
            const version = ++loading;
            retry.hidden = true;
            if (!info) message("Loading…");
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
                if (info.is_owner) ruleEditor.load(info, keep);
                reader.hidden = info.is_owner;
                if (!info.is_owner) {
                    if (info.blocks) window.omexiRuleFormat.renderBlocks(reader, info.blocks);
                    else window.omexiRuleFormat.render(reader, info.rules);
                }
                find(".mod-rule-editor").hidden = !info.is_owner;
                const notice = rules.querySelector(".mod-notice");
                notice.hidden = !activeTimeout(info);
                if (!notice.hidden) notice.textContent = `You’re timed out in this server until ${date(info.timeout_until)}.`;
                if (page === "rules" && keep) syncDraft();
                else showPage(pages(info).includes(page) ? page : "rules", selected?.id || memberId);
                memberId = null;
            } catch (reason) {
                if (version !== loading) return;
                retry.hidden = false;
                message(reason.message || "Could not load these settings.", true);
            }
        }

        // The confirmation is a second native dialog. Escape goes back to the selected member.
        function promptAction(key, person) {
            if (confirmBox || saving) return;
            const [, title, description] = actions[key];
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
                <label for="mod-reason">${warning ? "Warning message" : "Reason (optional)"}</label>
                <textarea id="mod-reason" data-mod-reason rows="3" maxlength="500" aria-describedby="mod-visibility"
                    ${warning ? "required autofocus" : ""}></textarea>
                <small id="mod-visibility">${summary}</small>
                <div class="mod-error" role="alert"></div>
                <footer class="mod-footer">
                    <button type="button" data-mod-cancel ${warning ? "" : "autofocus"}>Cancel</button>
                    <button type="submit" class="${["ban", "kick"].includes(key) ? "mod-danger" : "mod-primary"}"
                        data-mod-confirm>${title}</button>
                </footer>
            </form>`;
            const identity = document.createElement("strong");
            identity.textContent = `${key === "unban" ? person.username : handle(person)} · ${server.name}`;
            box.querySelector("h2").after(identity);
            const form = box.querySelector("form");
            const input = box.querySelector("textarea");
            const submit = box.querySelector("[data-mod-confirm]");
            const check = () => { submit.disabled = warning && !input.value.trim(); };
            input.addEventListener("input", check);
            check();
            function dismiss() {
                if (confirmBox !== box) return;
                confirmBox = null;
                box.close();
                box.remove();
                if (pendingRefresh) queueMicrotask(refresh);
            }
            box.querySelector("[data-mod-cancel]").addEventListener("click", dismiss);
            box.addEventListener("keydown", event => {
                event.stopPropagation();
                // Closing a nested dialog from its native cancel event can also
                // cancel the parent settings dialog on the same Escape press.
                if (event.key === "Escape" && !event.isComposing) {
                    event.preventDefault();
                    if (!saving) dismiss();
                }
            });
            box.addEventListener("cancel", event => {
                event.stopPropagation();
                event.preventDefault();
                if (!saving) dismiss();
            });
            box.addEventListener("close", dismiss);
            form.addEventListener("submit", async event => {
                event.stopPropagation();
                event.preventDefault();
                if (saving || submit.disabled) return;
                saving = form.inert = true;
                const payload = { action: key, user_id: key === "unban" ? person.user_id : person.id, reason: input.value.trim() };
                if (isTimeout) payload.duration_minutes = Number(box.querySelector("select").value);
                const alert = box.querySelector(".mod-error");
                alert.textContent = "";
                try {
                    await api.moderateMember(server.id, payload);
                    if (destroyed) return;
                    dismiss();
                    message(actions[key][3] + ".");
                    showPage(page);
                    if (page === "members") search.focus({ preventScroll: true });
                    else container.focus({ preventScroll: true });
                } catch (reason) {
                    alert.textContent = reason.message || "Could not apply this action. Please try again.";
                } finally {
                    saving = form.inert = false;
                }
            });
            panel.append(box);
            box.showModal();
        }

        async function saveRules() {
            if (saving || !dirty() || !ruleEditor.sync()) return;
            saving = panel.inert = true;
            loading++;
            message();
            try {
                const result = await api.updateServerRules(server.id, ruleEditor.value());
                if (destroyed) return;
                info.rules = result.rules;
                info.blocks = result.blocks;
                ruleEditor.load(info);
                syncDraft();
                onRulesSaved?.(server.id, result);
                message("Server rules saved.");
            } catch (reason) {
                message(reason.message || "Could not save the rules. Please try again.", true);
            } finally {
                saving = panel.inert = false;
                if (!destroyed && !container.hidden && page === "rules") ruleEditor.focus();
            }
        }

        function activeFilters() {
            return fields.filter(field => field.value || !field.validity.valid).length;
        }

        function hasFilters() {
            return Boolean(search.value || sort.selectedIndex || activeFilters());
        }

        function filter() {
            clear.hidden = !search.value;
            reset.hidden = !hasFilters();
            total.textContent = "";
            const count = activeFilters();
            toggle.querySelector("span").textContent = count ? `Filters (${count})` : "Filters";
            listing++;
            items.replaceChildren();
            more.hidden = true;
            empty.textContent = "Searching…";
            clearTimeout(timer);
            timer = setTimeout(() => void list(), 200);
        }

        retry.addEventListener("click", refresh);
        find(".mod-rule-editor").addEventListener("rule-change", () => { message(); syncDraft(); });
        find("[data-mod-save]").addEventListener("click", saveRules);
        find("[data-mod-discard]").addEventListener("click", () => {
            ruleEditor.load(info);
            ruleEditor.focus();
            message();
            syncDraft();
        });
        more.addEventListener("click", () => void list({ append: true }));
        find(".mod-member-tools").addEventListener("input", filter);
        toggle.addEventListener("click", () => {
            filters.hidden = !filters.hidden;
            toggle.setAttribute("aria-expanded", String(!filters.hidden));
        });
        reset.addEventListener("click", () => {
            search.value = "";
            sort.selectedIndex = 0;
            for (const field of fields) field.value = "";
            search.focus();
            filter();
        });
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
        return { show, refresh, destroy, dirty, busy, setBackground: ruleEditor.setBackground };
    }

    window.omexiServerModeration = Object.freeze({ mount, pages });
})();
