(() => {
    "use strict";

    const chat = [
        ["Conversation", [
            ["read_messages", "Read messages", "View chat history and receive new messages."],
            ["send_messages", "Send messages", "Post new messages in the chat."],
            ["reply", "Reply to messages", "Quote earlier messages in a reply."],
            ["attach_code", "Attach code blocks", "Include code blocks and side notes."],
            ["ping", "Ping members", "Send active mentions. Silent mentions are always available."]
        ]],
        ["Own messages", [
            ["edit_own", "Edit own messages", "Change messages they’ve already sent."],
            ["delete_own", "Delete own messages", "Remove their own messages from the conversation."]
        ]]
    ];
    const states = [
        [-1, "Deny", "M6 6l12 12M18 6 6 18"],
        [0, "Inherit", "M16 4 8 20"],
        [1, "Allow", "M4 12l5 5L20 6"]
    ];
    const icon = path => `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
    const people = icon("M3 20v-1a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v1M13 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M17 4a3.5 3.5 0 0 1 0 6.5M18 14q4 1 4 6");
    const closeIcon = icon(states[0][2]);

    // Only static permission definitions enter the template. Names and handles use textContent.
    function permissionRow([key, label, description]) {
        return `<div class="roles-permission" data-role-permission="${key}">
            <div>
                <strong id="roles-${key}">${label}</strong>
                <small id="roles-${key}-copy">${description}</small>
                <small data-role-effect id="roles-${key}-effect"></small>
            </div>
            <div class="roles-switch" role="radiogroup" aria-labelledby="roles-${key}"
                aria-describedby="roles-${key}-copy roles-${key}-effect">
                ${states.map(([value, title, path]) => `<label data-choice="${value}">
                    <input type="radio" name="${key}" value="${value}" aria-label="${title}">
                    ${icon(path)}
                </label>`).join("")}
            </div>
        </div>`;
    }

    function ask(title, description, confirmText, action) {
        const box = document.createElement("dialog");
        box.className = "server-dialog roles-confirm";
        box.setAttribute("aria-labelledby", "roles-confirm-title");
        box.setAttribute("aria-describedby", "roles-confirm-copy");
        box.innerHTML = `<h2 id="roles-confirm-title"></h2><p id="roles-confirm-copy"></p>
            <form method="dialog" class="server-dialog-footer">
                <button value="cancel" autofocus>Cancel</button>
                <button value="confirm" class="roles-danger" data-role-confirm></button>
            </form>`;
        box.querySelector("h2").textContent = title;
        box.querySelector("p").textContent = description;
        box.querySelector("[data-role-confirm]").textContent = confirmText;
        box.addEventListener("keydown", event => event.stopPropagation());
        box.addEventListener("close", () => {
            box.remove();
            if (box.returnValue === "confirm") action();
        });
        document.body.append(box);
        box.showModal();
    }

    async function open({ scope, id, name }, trigger) {
        if (document.querySelector(".roles-dialog[open]")) return;
        const api = window.omexiApi;
        const server = scope === "servers";
        const sections = [...chat, [server ? "Server" : "Group", [
            ["invite", "Invite people", server ? "Share invites to server channels." : "Share the group invite code."],
            ...server ? [
                ["create_channels", "Create channels", "Add new text channels to the server."],
                ["delete_channels", "Delete channels", "Permanently remove a channel, its messages and its invites."]
            ] : []
        ]]];
        const dialog = document.createElement("dialog");
        dialog.className = "roles-dialog";
        dialog.setAttribute("aria-labelledby", "roles-title");
        dialog.innerHTML = `
            <header class="roles-head">
                <span class="roles-shield">${icon("M12 3l8 3v6q0 5-8 9-8-4-8-9V6l8-3ZM9 12l2 2 4-4")}</span>
                <div><h2 id="roles-title">Roles &amp; permissions</h2><p></p></div>
                <button type="button" data-role-close aria-label="Close roles" autofocus>${closeIcon}</button>
            </header>
            <div class="roles-loading" role="status">Loading roles…</div>
            <div class="roles-body" hidden>
                <aside class="roles-sidebar" aria-label="Roles">
                    <div class="roles-count"><strong>Roles</strong><span></span></div>
                    <select aria-label="Choose role" data-role-select></select>
                    <button type="button" data-role-create>${icon("M5 12h14M12 5v14")} New role</button>
                    <input type="text" data-role-filter aria-label="Find a role" placeholder="Find a role" hidden>
                    <div class="roles-list" role="group" aria-label="Roles by priority"></div>
                    <p>Higher priorities appear first. Members keep every permission granted by any of their roles.</p>
                </aside>
                <div class="roles-main">
                    <form class="roles-form" novalidate>
                        <div class="roles-scroll">
                            <div class="roles-fields">
                                <label>Role name<input type="text" placeholder="Name this role" maxlength="40" autocomplete="off" data-role-name required></label>
                                <label>Priority<input type="number" min="1" max="255" step="1" inputmode="numeric" data-role-priority required></label>
                                <button type="button" data-role-members>${people} <span></span></button>
                            </div>
                            <p class="roles-about"></p>
                            <div class="roles-key">
                                <h3>Permissions</h3>
                                <div>${states.map(([value, title, path]) => `<span data-choice="${value}">${icon(path)} ${title}</span>`).join("")}</div>
                            </div>
                            ${sections.map(([heading, rows]) => `<section class="roles-section">
                                <h4>${heading}</h4>${rows.map(permissionRow).join("")}
                            </section>`).join("")}
                            <button type="button" data-role-delete>${icon("M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7")} Delete role</button>
                        </div>
                        <div class="roles-apply server-dialog-footer" hidden>
                            <p role="status"></p>
                            <button type="button" data-role-discard>Discard</button>
                            <button type="submit" class="server-dialog-action--primary" data-role-save>Apply</button>
                        </div>
                    </form>
                    <section class="roles-members" hidden>
                        <button type="button" data-role-back>${icon("M20 12H4m7-7-7 7 7 7")} Permissions</button>
                        <h3></h3>
                        <p></p>
                        <div class="roles-search">
                            <input type="text" placeholder="Search by name or ID" aria-label="Find a member" data-role-search maxlength="80" autocomplete="off">
                            <label><input type="checkbox" data-role-assigned> Assigned only</label>
                        </div>
                        <div class="roles-roster">
                            <div data-role-people></div>
                            <p role="status"></p>
                            <button type="button" data-role-more hidden>Load more</button>
                        </div>
                    </section>
                    <p role="alert" class="roles-error"></p>
                </div>
            </div>`;
        const find = selector => dialog.querySelector(selector);
        const create = find("[data-role-create]");
        const list = find(".roles-list");
        const filter = find("[data-role-filter]");
        const select = find("[data-role-select]");
        const form = find("form");
        const fields = form.elements;
        const permissions = [...form.querySelectorAll("[data-role-permission]")];
        const roleName = find("[data-role-name]");
        const priority = find("[data-role-priority]");
        const membersButton = find("[data-role-members]");
        const remove = find("[data-role-delete]");
        const apply = find(".roles-apply");
        const save = find("[data-role-save]");
        const error = find(".roles-error");
        const members = find(".roles-members");
        const search = find("[data-role-search]");
        const assigned = find("[data-role-assigned]");
        const peopleList = find("[data-role-people]");
        const memberStatus = find(".roles-roster [role=status]");
        const more = find("[data-role-more]");
        let roles, everyone, selected, ownerId;
        let dirty = false;
        let busy = false;
        let timer, cursor, queryVersion = 0;

        function guarded(action) {
            if (busy) return;
            if (dirty) ask("Discard changes?", "You’ll lose the unsaved changes to this role.", "Discard", action);
            else action();
        }

        function close() {
            guarded(() => dialog.close());
        }

        async function write(action) {
            if (busy) return;
            busy = true;
            const body = find(".roles-body");
            const focus = document.activeElement;
            body.inert = true;
            error.textContent = "";
            try {
                await action();
            } catch (reason) {
                error.textContent = reason.message || "Could not save your changes. Try again.";
            } finally {
                body.inert = busy = false;
                const target = focus?.isConnected && focus.getClientRects().length ? focus : list.querySelector("[aria-current]");
                target?.focus({ preventScroll: true });
            }
        }

        function updateList() {
            const rows = selected.id ? roles : [selected, ...roles];
            const query = filter.value.trim().toLowerCase();
            find(".roles-count span").textContent = roles.length + " / 256";
            create.disabled = roles.length >= 256 || !selected.id;
            create.title = roles.length >= 256 ? "All priorities are in use" : "Create a role";
            filter.hidden = roles.length < 9;
            list.replaceChildren();
            select.replaceChildren();
            for (const role of rows) {
                const label = role.name || "New role";
                select.add(new Option(role.priority + " · " + label, role.id || "", false, role === selected));
                if (query && !label.toLowerCase().includes(query) && !String(role.priority).startsWith(query)) continue;
                const item = document.createElement("button");
                item.type = "button";
                item.tabIndex = -1;
                item.dataset.roleId = role.id || "";
                item.title = label + " · Priority " + role.priority;
                item.innerHTML = "<span></span><strong></strong>";
                item.querySelector("span").textContent = role.priority;
                item.querySelector("strong").textContent = label;
                if (role === selected) item.setAttribute("aria-current", "true");
                if (role === everyone) item.insertAdjacentHTML("beforeend", icon("M6 10h12v10H6zM8 10V7a4 4 0 1 1 8 0v3"));
                item.addEventListener("click", () => {
                    if (role !== selected || form.hidden) guarded(() => {
                        edit(role);
                        list.querySelector("[aria-current]")?.focus({ preventScroll: true });
                    });
                });
                list.append(item);
            }
            if (!list.childElementCount) list.textContent = "No matching roles.";
            else (list.querySelector("[aria-current]") || list.firstElementChild).tabIndex = 0;
        }

        function readForm() {
            return {
                name: roleName.value.trim(),
                priority: priority.valueAsNumber,
                permissions: Object.fromEntries(permissions.map(row => {
                    const key = row.dataset.rolePermission;
                    return [key, Number(fields[key].value)];
                }))
            };
        }

        function updateForm() {
            error.textContent = "";
            const draft = readForm();
            const basic = selected === everyone;
            const currentItem = list.querySelector("[aria-current]");
            const draftName = draft.name || selected.name || "New role";
            const draftPriority = priority.value || "–";
            if (currentItem) {
                currentItem.querySelector("span").textContent = draftPriority;
                currentItem.querySelector("strong").textContent = draftName;
                currentItem.title = draftName + " · Priority " + draftPriority;
            }
            select.selectedOptions[0].textContent = draftPriority + " · " + draftName;
            const conflict = roles.find(role => role !== selected && role.priority === draft.priority);
            const badPriority = !basic && (!priority.validity.valid || conflict);
            const badName = !draft.name;
            dirty = !selected.id || draft.name !== selected.name || draft.priority !== selected.priority ||
                Object.keys(draft.permissions).some(key => draft.permissions[key] !== selected.permissions[key]);
            apply.hidden = !dirty;
            save.disabled = Boolean(badPriority || badName || !dirty);
            priority.setAttribute("aria-invalid", String(Boolean(badPriority)));
            find(".roles-apply p").textContent = conflict ? "Priority already belongs to “" + conflict.name + "”."
                : badPriority ? "Choose a whole number from 1 to 255."
                : badName ? "Enter a role name." : selected.id ? "Apply changes?" : "Create this role?";
            membersButton.disabled = dirty;
            membersButton.title = dirty ? "Save this role before managing members" : "View role members";
            membersButton.querySelector("span").textContent = "Members" + (selected.id ? " · " + selected.member_count : "");
            remove.disabled = dirty;

            // A grant from Everyone survives even an explicit deny. Other assigned
            // roles can grant additional access beyond this two-role preview.
            const granted = key => draft.permissions[key] === 1 || (!basic && everyone.permissions[key] === 1);
            for (const row of permissions) {
                const key = row.dataset.rolePermission;
                const effect = row.querySelector("[data-role-effect]");
                const chatPermission = !["invite", "create_channels", "delete_channels"].includes(key);
                const baseGrant = !basic && draft.permissions[key] !== 1 && everyone.permissions[key] === 1;
                const needs = granted(key) && chatPermission && !granted("read_messages") ? "Requires Read messages"
                : granted(key) && (key === "reply" || key === "attach_code") && !granted("send_messages") ? "Requires Send messages" : "";
                effect.textContent = [baseGrant ? "Granted by Everyone" : "", needs].filter(Boolean).join(" · ");
                effect.classList.toggle("roles-warning", Boolean(needs || (baseGrant && draft.permissions[key] === -1)));
            }
        }

        function edit(role) {
            clearTimeout(timer);
            queryVersion++;
            selected = role;
            const basic = role === everyone;
            form.hidden = false;
            members.hidden = true;
            roleName.value = role.name;
            priority.value = role.priority;
            roleName.disabled = priority.disabled = basic;
            priority.title = basic ? "Everyone always has priority 0" : "Choose an unused priority from 1 to 255";
            remove.hidden = basic || !role.id;
            save.textContent = role.id ? "Apply" : "Create role";
            find(".roles-about").textContent = basic
                ? "Every member gets this role automatically. New roles inherit these permissions. The owner always has full access."
                : "New roles inherit from Everyone. Any role can grant access. To limit a permission, turn it off for Everyone first.";
            for (const row of permissions) {
                const key = row.dataset.rolePermission;
                fields[key].value = String(role.permissions[key] || 0);
                row.querySelector('[data-choice="-1"]').title = "Deny for this role. Members keep access granted by other roles.";
                row.querySelector('[data-choice="0"]').title = basic ? "No default grant" : "Inherit from Everyone";
                row.querySelector('[data-choice="1"]').title = "Allow for anyone with this role";
            }
            const neutral = basic ? "Default off" : "Inherit";
            find('.roles-key [data-choice="0"]').lastChild.textContent = " " + neutral;
            form.querySelectorAll('input[value="0"]').forEach(input => input.setAttribute("aria-label", neutral));
            filter.value = "";
            updateList();
            updateForm();
            find(".roles-scroll").scrollTop = 0;
            list.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
            if (!role.id) roleName.focus();
        }

        function memberRow(member) {
            const label = document.createElement("label");
            label.innerHTML = '<span class="roles-initial"></span><span><strong></strong><small></small></span><input type="checkbox">';
            const display = member.display_name || member.username;
            label.querySelector(".roles-initial").textContent = [...display][0]?.toUpperCase();
            label.querySelector("strong").textContent = display + (member.id === ownerId ? " · Owner" : "");
            label.querySelector("small").textContent = "@" + member.username + "#" + member.discriminator;
            const box = label.querySelector("input");
            box.dataset.roleMember = member.id;
            box.checked = selected === everyone || member.role_ids.includes(selected.id);
            box.disabled = selected === everyone;
            box.addEventListener("change", () => {
                const next = box.checked;
                box.checked = !next;
                void write(async () => {
                    await api.setRoleMember(scope, id, selected.id, member.id, next);
                    box.checked = next;
                    selected.member_count += next ? 1 : -1;
                    if (!next && assigned.checked) {
                        label.remove();
                        if (!peopleList.childElementCount && !cursor) memberStatus.textContent = "No matching members.";
                    }
                });
            });
            return label;
        }

        function loadMembers({ append = false, debounce = false } = {}) {
            const version = ++queryVersion;
            clearTimeout(timer);
            error.textContent = "";
            more.hidden = true;
            memberStatus.textContent = "Loading members…";
            if (!append) {
                cursor = null;
                peopleList.replaceChildren();
                find(".roles-roster").scrollTop = 0;
            }
            timer = setTimeout(async () => {
                try {
                    const result = await api.getRoles(scope, id, {
                        q: search.value.trim(),
                        after: cursor || undefined,
                        role_id: assigned.checked ? selected.id : undefined
                    });
                    if (version !== queryVersion) return;
                    cursor = result.next_cursor;
                    peopleList.append(...result.members.map(memberRow));
                    more.hidden = !cursor;
                    memberStatus.textContent = peopleList.childElementCount ? "" : "No matching members.";
                } catch (reason) {
                    if (version !== queryVersion) return;
                    memberStatus.textContent = reason.message || "Could not load members.";
                    more.hidden = false;
                }
            }, debounce ? 180 : 0);
        }

        function showMembers() {
            form.hidden = true;
            members.hidden = false;
            find(".roles-members h3").textContent = selected.name;
            find(".roles-members > p").textContent = selected === everyone
                ? "Every member has this role. It can’t be removed."
                : "Tick a member to assign this role or untick to remove it. Changes save immediately.";
            assigned.checked = false;
            assigned.parentElement.hidden = selected === everyone;
            search.value = "";
            search.focus();
            loadMembers();
        }

        // Keep up to 256 roles within a single tab stop.
        list.addEventListener("keydown", event => {
            const next = {
                ArrowDown: event.target.nextElementSibling,
                ArrowUp: event.target.previousElementSibling,
                Home: list.firstElementChild,
                End: list.lastElementChild
            }[event.key];
            if (!next) return;
            event.preventDefault();
            list.querySelector('[tabindex="0"]').tabIndex = -1;
            next.tabIndex = 0;
            next.focus();
        });
        filter.addEventListener("input", () => { updateList(); updateForm(); });
        select.addEventListener("change", () => {
            const role = roles.find(item => String(item.id) === select.value);
            select.value = selected.id || "";
            if (role) guarded(() => edit(role));
        });
        create.addEventListener("click", () => guarded(() => {
            const used = new Set(roles.map(role => role.priority));
            let next = 1;
            while (used.has(next)) next++;
            if (next <= 255) edit({ name: "", priority: next, permissions: {} });
        }));
        form.addEventListener("input", updateForm);
        form.addEventListener("submit", event => {
            event.preventDefault();
            if (save.disabled) return;
            void write(async () => {
                const body = readForm();
                const { role } = selected.id
                    ? await api.updateRole(scope, id, selected.id, selected === everyone ? { permissions: body.permissions } : body)
                    : await api.createRole(scope, id, body);
                if (selected === everyone) everyone = role;
                roles = [...roles.filter(item => item.id !== role.id), role].sort((a, b) => b.priority - a.priority);
                edit(role);
            });
        });
        find("[data-role-discard]").addEventListener("click", () => edit(selected.id ? selected : everyone));
        remove.addEventListener("click", () => {
            if (!selected.id || selected === everyone) return;
            ask("Delete “" + selected.name + "”?", "Members will lose permissions granted only by this role. This can’t be undone.", "Delete role", () => {
                void write(async () => {
                    await api.deleteRole(scope, id, selected.id);
                    roles = roles.filter(item => item !== selected);
                    edit(everyone);
                });
            });
        });
        membersButton.addEventListener("click", showMembers);
        find("[data-role-back]").addEventListener("click", () => {
            edit(selected);
            membersButton.focus();
        });
        search.addEventListener("input", () => loadMembers({ debounce: true }));
        assigned.addEventListener("change", () => loadMembers());
        more.addEventListener("click", () => loadMembers({ append: true }));
        find("[data-role-close]").addEventListener("click", close);
        // The settings dialog underneath has its own Escape and Tab handlers.
        dialog.addEventListener("keydown", event => event.stopPropagation());
        dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
        dialog.addEventListener("close", () => {
            clearTimeout(timer);
            queryVersion++;
            dialog.remove();
            if (trigger?.isConnected) trigger.focus({ preventScroll: true });
        });
        find(".roles-head p").textContent = name;
        document.body.append(dialog);
        dialog.showModal();
        try {
            const result = await api.getRoles(scope, id);
            if (!dialog.open) return;
            roles = result.roles.sort((a, b) => b.priority - a.priority);
            everyone = roles.find(role => role.priority === 0);
            ownerId = result.owner_id;
            find(".roles-loading").hidden = true;
            find(".roles-body").hidden = false;
            edit(everyone);
        } catch (reason) {
            find(".roles-body").hidden = true;
            find(".roles-loading").hidden = false;
            find(".roles-loading").textContent = reason.message || "Could not load roles. Close this window and try again.";
        }
    }

    window.omexiRoles = Object.freeze({ open });
})();
