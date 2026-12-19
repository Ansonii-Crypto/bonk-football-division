(() => {
    "use strict";

    const chat = [
        ["Conversation", [
            ["read_messages", "Read messages", "View chat history and receive new messages."],
            ["send_messages", "Send messages", "Post new messages in the chat."],
            ["ping", "Ping members", "Send active mentions. Silent mentions are always available."],
            ["reply", "Reply to messages", "Quote earlier messages in a reply."],
            ["attach_code", "Attach code blocks", "Include code blocks and side notes."]
        ]],
        ["Own messages", [
            ["edit_own", "Edit own messages", "Change messages they’ve already sent."],
            ["delete_own", "Delete own messages", "Remove their own messages from the conversation."]
        ]]
    ];
    const moderation = ["Member moderation", [
        ["ban_members", "Ban members", "Remove members and block their return. Manage the ban list."],
        ["kick_members", "Kick members", "Remove members. They can join again with an invite."],
        ["timeout_members", "Time out members", "Pause sending and editing for up to 28 days, or lift a timeout."],
        ["warn_members", "Warn members", "Send private warnings that members can acknowledge."],
        ["view_mod_log", "View moderation log", "See who took action, when and why, including private warnings."]
    ]];
    function permissionSections(server) {
        return [[server ? "Server management" : "Group access", [
            ...(server ? [
                ["delete_channels", "Delete channels", "Permanently remove a channel, its messages and its invites."],
                ["create_channels", "Create channels", "Add new text channels to the server."]
            ] : []),
            ["invite", "Invite people", server ? "Share invites to server channels." : "Share the group invite code."]
        ]], ...(server ? [moderation] : []), ...chat];
    }

    const chatKeys = new Set(chat.flatMap(([, rows]) => rows.map(([key]) => key)));
    const states = [
        [-1, "Deny", "M6 6l12 12M18 6 6 18"],
        [0, "Inherit", "M16 4 8 20"],
        [1, "Allow", "M4 12l5 5L20 6"]
    ];
    const icon = path => `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
    const people = icon("M3 20v-1a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v1M13 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M17 4a3.5 3.5 0 0 1 0 6.5M18 14q4 1 4 6");
    const closeIcon = icon(states[0][2]);
    const roleIcons = {
        shield: "M12 2.5 20 6v6q0 5.5-8 9.5Q4 17.5 4 12V6zM9 12l2 2 4-4",
        crown: "M3 6l5 5 4-8 4 8 5-5-2 11H5zM6 21h12",
        star: "m12 2 3.1 6.5 7.1 1-5.1 5 1.2 7-6.3-3.3-6.3 3.3 1.2-7-5.1-5 7.1-1z",
        bolt: "M14 2 4 14h7l-1 8 10-12h-7z",
        heart: "M12 21 3.8 13C-1.9 6.7 6.8-.6 12 6.2 17.2-.6 25.9 6.7 20.2 13z",
        sparkles: "M10 4q.8 8 8 9-7.2.9-8 9-.8-8.1-8-9 7.2-1 8-9M19 2v6M16 5h6",
        diamond: "M6 4h12l4 6-10 11L2 10zM2 10h20M9 4l-1 6 4 11 4-11-1-6",
        flame: "M13 2c3.6 4 7 8.3 7 12a8 8 0 0 1-16 0q0-3.5 3-7 0 4 2.5 4C12 9 13 6 13 2M9 21q-1.5-3.7 3-7 4.5 3.3 3 7",
        leaf: "M5 18C1 11 6 5 12 5q5 0 9-3c1 13-5 20-16 16ZM3 21l12-11",
        moon: "M21 14a9.4 9.4 0 0 1-11-11 9.45 9.45 0 1 0 11 11Z",
        code: "m7 7-5 5 5 5m10-10 5 5-5 5m-3-14-4 18",
        music: "M9 17.5a3 3 0 1 1-6 0 3 3 0 1 1 6 0V6l11-3v12a3 3 0 1 1-6 0 3 3 0 1 1 6 0M9 10l11-3"
    };
    const validColour = value => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
    function isLight(value) {
        const [r, g, b] = value.slice(1).match(/../g).map(channel => parseInt(channel, 16));
        return 0.299 * r + 0.587 * g + 0.114 * b > 150;
    }
    const validAngle = value => Number.isInteger(value) && value >= 0 && value < 360;
    const validPriority = value => Number.isInteger(value) && value >= 1 && value <= 255;
    const defaultAppearance = { icon: null, color: null, endColor: null, angle: 90 };
    let gradientId = 0;
    let editorId = 0;

    // The editor, preview and member lists all render the same public role badge.
    function decorate(element, appearance) {
        const { color, endColor, angle, icon: key } = appearance || defaultAppearance;
        const text = document.createElement("bdi");
        text.textContent = element.textContent;
        element.classList.add("omexi-role-label");
        const lightStart = validColour(color) && isLight(color);
        const lightEnd = validColour(endColor) ? isLight(endColor) : lightStart;
        element.classList.toggle("is-light-role", lightStart && lightEnd);
        element.classList.toggle("is-mixed-role", lightStart !== lightEnd);
        element.replaceChildren(text);
        if (Object.hasOwn(roleIcons, key)) element.insertAdjacentHTML("afterbegin", icon(roleIcons[key]));
        if (!validColour(color)) return;
        const svg = element.querySelector("svg");
        text.style.color = color;
        if (svg) svg.style.color = color;
        if (!validColour(endColor) || !validAngle(angle)) return;
        text.style.backgroundImage = `linear-gradient(${angle}deg, ${color}, ${endColor})`;
        text.className = "omexi-role-gradient";
        if (svg) {
            const id = "role-ink-" + ++gradientId;
            svg.insertAdjacentHTML("afterbegin", `<defs>
                <linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="2" y1="12" x2="22" y2="12"
                    gradientTransform="rotate(${angle - 90} 12 12)">
                    <stop stop-color="${color}"/><stop offset="1" stop-color="${endColor}"/>
                </linearGradient></defs>`);
            svg.setAttribute("stroke", `url(#${id})`);
        }
    }

    function colourField(prefix, name, label) {
        return `<div class="roles-colour-field">
            <label for="${prefix}-${name}">${label}</label>
            <div>
                <button class="omexi-colour-swatch" type="button" aria-label="Choose ${label.toLowerCase()}"></button>
                <input type="text" id="${prefix}-${name}" data-role-${name} spellcheck="false" autocomplete="off">
            </div>
        </div>`;
    }

    function appearanceFields(prefix) {
        return `<section class="roles-look" aria-labelledby="${prefix}-look-title">
            <div class="roles-look-title">
                <h3 id="${prefix}-look-title">Appearance</h3>
                <strong data-role-preview></strong>
            </div>
            <div class="roles-colours">
                <div>
                    <h4 id="${prefix}-colour-title">Role colour</h4>
                    <div class="roles-modes" role="group" aria-labelledby="${prefix}-colour-title">
                        <button type="button" data-role-colour-mode="default">Default</button>
                        <button type="button" data-role-colour-mode="solid">Solid</button>
                        <button type="button" data-role-colour-mode="gradient">Gradient</button>
                    </div>
                </div>
                <div class="roles-stops">
                    ${colourField(prefix, "color", "Role colour")}
                    ${colourField(prefix, "end-color", "End colour")}
                    <div class="roles-angle">
                        <label for="${prefix}-angle">Angle</label>
                        <div>
                            ${icon("M12 21V3m-7 7 7-7 7 7")}
                            <input type="number" id="${prefix}-angle" data-role-angle aria-label="Angle in degrees" min="0" max="359" step="1">
                            <span>°</span>
                        </div>
                    </div>
                </div>
            </div>
            <div class="roles-icon-picker">
                <button type="button" data-role-icon-toggle aria-expanded="false" aria-controls="${prefix}-icons">
                    <span id="${prefix}-icons-title">Role icon</span>
                    <span data-role-icon-current></span>
                    ${icon("m6 9 6 6 6-6")}
                </button>
                <div class="roles-icons" data-role-icons id="${prefix}-icons" role="group" aria-labelledby="${prefix}-icons-title" hidden>
                    <button type="button" data-role-icon="" aria-label="No icon" title="No icon">${icon("M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M5.6 5.6l12.8 12.8")}</button>
                    ${Object.entries(roleIcons).map(([key, path]) => {
                        const label = key[0].toUpperCase() + key.slice(1);
                        return `<button type="button" data-role-icon="${key}" aria-label="${label}" title="${label}">${icon(path)}</button>`;
                    }).join("")}
                </div>
            </div>
        </section>`;
    }

    // Only static permission definitions enter the template. Names and handles use textContent.
    function permissionRow(prefix, [key, label, description]) {
        const id = `${prefix}-${key}`;
        return `<div class="roles-permission" data-role-permission="${key}">
            <div>
                <strong id="${id}">${label}</strong>
                <small id="${id}-copy">${description}</small>
                <small data-role-effect id="${id}-effect"></small>
            </div>
            <div class="roles-switch" role="radiogroup" aria-labelledby="${id}"
                aria-describedby="${id}-copy ${id}-effect">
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
        box.addEventListener("keydown", event => {
            event.stopPropagation();
            if (event.key === "Escape") {
                event.preventDefault();
                box.close("cancel");
            }
        });
        box.addEventListener("close", () => {
            box.remove();
            if (box.returnValue === "confirm") action();
        });
        document.body.append(box);
        box.showModal();
        return box;
    }

    function mount(container, { scope, id, name }) {
        const api = window.omexiApi;
        const server = scope === "servers";
        const sections = permissionSections(server);
        const prefix = "roles-" + ++editorId;
        const editor = document.createElement("div");
        editor.className = "roles-editor";
        editor.setAttribute("role", "group");
        editor.setAttribute("aria-label", name ? "Roles for " + name : "Roles and permissions");
        editor.innerHTML = `
            <div class="roles-loading">
                <span role="status">Loading roles…</span>
                <button type="button" data-role-retry hidden>Try again</button>
            </div>
            <div class="roles-body" hidden>
                <aside class="roles-sidebar" aria-label="Roles">
                    <div class="roles-count"><strong>Roles</strong><span></span></div>
                    <select aria-label="Choose role" data-role-select></select>
                    <button type="button" data-role-create>${icon("M5 12h14M12 5v14")} New role</button>
                    <input type="text" data-role-filter aria-label="Find a role" placeholder="Find a role" hidden>
                    <div class="roles-list" role="group" aria-label="Roles by priority"></div>
                    <p>The highest priority role with a colour or icon appears in member lists. Members keep every permission granted by any of their roles.</p>
                </aside>
                <div class="roles-main">
                    <form class="roles-form" novalidate>
                        <div class="roles-scroll">
                            <div class="roles-fields">
                                <label>Role name<input type="text" placeholder="Name this role" maxlength="40" autocomplete="off" data-role-name required></label>
                                <label>Priority<input type="number" min="1" max="255" step="1" inputmode="numeric" data-role-priority required></label>
                                <button type="button" data-role-members>${people} <span></span></button>
                                <button type="button" data-role-remove-draft>${closeIcon} Remove draft</button>
                            </div>
                            <p class="roles-about"></p>
                            ${appearanceFields(prefix)}
                            <div class="roles-key">
                                <h3>Permissions</h3>
                                <div>${states.map(([value, title, path]) => `<span data-choice="${value}">${icon(path)} ${title}</span>`).join("")}</div>
                            </div>
                            ${sections.map(([heading, rows]) => `<section class="roles-section">
                                <h4>${heading}</h4>
                                ${heading === moderation[0] ? '<p class="roles-about">Moderators can act only on members below their highest role. The server owner always ranks first.</p>' : ""}
                                ${rows.map(row => permissionRow(prefix, row)).join("")}
                            </section>`).join("")}
                            <button type="button" data-role-delete>${icon("M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7")} Delete role</button>
                        </div>
                        <div class="roles-apply server-dialog-footer" hidden>
                            <div class="roles-pending">
                                <p role="status"></p>
                                <button type="button" data-role-review hidden>Review</button>
                            </div>
                            <button type="button" data-role-discard>Discard</button>
                            <button type="submit" class="server-dialog-action--primary" data-role-save>Save changes</button>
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
        const find = selector => editor.querySelector(selector);
        const loading = find(".roles-loading");
        const status = find(".roles-loading [role=status]");
        const retry = find("[data-role-retry]");
        const body = find(".roles-body");
        const create = find("[data-role-create]");
        const list = find(".roles-list");
        const filter = find("[data-role-filter]");
        const select = find("[data-role-select]");
        const form = find("form");
        const fields = form.elements;
        const permissions = [...form.querySelectorAll("[data-role-permission]")];
        const roleName = find("[data-role-name]");
        const priority = find("[data-role-priority]");
        const preview = find("[data-role-preview]");
        const color = find("[data-role-color]");
        const endColor = find("[data-role-end-color]");
        const angle = find("[data-role-angle]");
        const modes = [...editor.querySelectorAll("[data-role-colour-mode]")];
        const iconToggle = find("[data-role-icon-toggle]");
        const currentIcon = find("[data-role-icon-current]");
        const iconPanel = find("[data-role-icons]");
        const icons = [...iconPanel.querySelectorAll("[data-role-icon]")];
        const membersButton = find("[data-role-members]");
        const removeDraft = find("[data-role-remove-draft]");
        const remove = find("[data-role-delete]");
        const apply = find(".roles-apply");
        const save = find("[data-role-save]");
        const review = find("[data-role-review]");
        const discard = find("[data-role-discard]");
        const error = find(".roles-error");
        const members = find(".roles-members");
        const search = find("[data-role-search]");
        const assigned = find("[data-role-assigned]");
        const peopleList = find("[data-role-people]");
        const memberStatus = find(".roles-roster [role=status]");
        const more = find("[data-role-more]");
        let roles, everyone, selected, ownerId, mode, roleIcon;
        // Keep the saved record untouched until the whole batch commits. A new
        // role has a local key so it can be selected before it has a database ID.
        const drafts = new Map();
        const dirty = () => drafts.size > 0;
        const view = role => drafts.get(role) || role;
        const keyOf = role => String(role.id || role.localKey);
        const labelOf = role => view(role).name.trim() || "New role";
        function priorityOf(role) {
            const number = view(role).priority;
            if (role === everyone) return 0;
            return validPriority(number) ? number : null;
        }

        function firstFreePriority() {
            const used = new Set(roles.map(priorityOf));
            for (let number = 1; number <= 255; number++) {
                if (!used.has(number)) return number;
            }
            return null;
        }

        let draftNumber = 0;
        let busy = false;
        let destroyed = false;
        let confirmation;
        let timer, cursor, queryVersion = 0;

        function destroy() {
            if (destroyed) return;
            destroyed = true;
            clearTimeout(timer);
            queryVersion++;
            window.omexiColourPicker?.dismissWithin(editor);
            confirmation?.close();
            drafts.clear();
            editor.remove();
        }

        async function write(action) {
            if (busy || destroyed) return;
            busy = true;
            const focus = document.activeElement;
            body.inert = true;
            error.textContent = "";
            try {
                await action();
            } catch (reason) {
                error.textContent = reason.message || "Could not save your changes. Try again.";
            } finally {
                body.inert = busy = false;
                // A tab switch while saving must keep focus in the newly active tab.
                const active = document.activeElement;
                if (!destroyed && editor.getClientRects().length && (active === document.body || editor.contains(active))) {
                    const target = [focus, list.querySelector("[aria-current]"), select]
                        .find(node => editor.contains(node) && node.getClientRects().length);
                    target?.focus({ preventScroll: true });
                }
            }
        }

        function updateRow(role, item, option) {
            const data = view(role);
            const label = labelOf(role);
            const number = priorityOf(role) ?? "–";
            const modified = drafts.has(role);
            option.textContent = number + " · " + label + (modified ? " •" : "");
            if (!item) return;
            item.toggleAttribute("data-modified", modified);
            item.title = label + " · Priority " + number + (modified ? " · Unsaved" : "");
            item.querySelector("span").textContent = number;
            const name = item.querySelector("strong");
            name.textContent = label;
            decorate(name, data.appearance);
        }

        function orderedRoles() {
            // Keep incomplete priorities below numbered roles, with Everyone always last.
            const rows = roles.filter(role => role !== everyone);
            rows.sort((a, b) => (priorityOf(b) ?? 0) - (priorityOf(a) ?? 0));
            rows.push(everyone);
            return rows;
        }

        function updateList() {
            const query = filter.value.trim().toLowerCase();
            find(".roles-count span").textContent = roles.length + " / 256";
            create.disabled = roles.length >= 256;
            create.title = roles.length >= 256 ? "All priorities are in use" : "Create a role";
            filter.hidden = roles.length < 9;
            list.replaceChildren();
            select.replaceChildren();
            for (const role of orderedRoles()) {
                const option = new Option("", keyOf(role), false, role === selected);
                select.add(option);
                if (query && !labelOf(role).toLowerCase().includes(query) && !String(priorityOf(role) ?? "").startsWith(query)) {
                    updateRow(role, null, option);
                    continue;
                }
                const item = document.createElement("button");
                item.type = "button";
                item.tabIndex = -1;
                item.dataset.roleId = keyOf(role);
                item.innerHTML = "<span></span><strong></strong>";
                updateRow(role, item, option);
                if (role === selected) item.setAttribute("aria-current", "true");
                if (role === everyone) item.insertAdjacentHTML("beforeend", icon("M6 10h12v10H6zM8 10V7a4 4 0 1 1 8 0v3"));
                item.addEventListener("click", () => {
                    if (role !== selected || form.hidden) {
                        edit(role);
                        list.querySelector("[aria-current]")?.focus({ preventScroll: true });
                    }
                });
                list.append(item);
            }
            if (!list.childElementCount) list.textContent = "No matching roles.";
            else (list.querySelector("[aria-current]") || list.firstElementChild).tabIndex = 0;
        }

        function updateSelection(priorityChanged) {
            // A priority edit can add or remove a search result. Otherwise move
            // only the edited row and option, keeping the other badges intact.
            if (priorityChanged && filter.value.trim()) return updateList();
            const item = list.querySelector("[aria-current]");
            const option = select.selectedOptions[0];
            updateRow(selected, item, option);
            if (!priorityChanged) return;
            const index = orderedRoles().indexOf(selected);
            if (index === option.index) return;
            item.remove();
            list.insertBefore(item, list.children[index] || null);
            option.remove();
            select.add(option, index);
            option.selected = true;
            item.scrollIntoView({ block: "nearest" });
        }

        function readForm() {
            return {
                name: roleName.value,
                priority: priority.value ? priority.valueAsNumber : null,
                appearance: {
                    icon: roleIcon,
                    color: mode === "default" ? null : color.value.trim().toUpperCase(),
                    endColor: mode === "gradient" ? endColor.value.trim().toUpperCase() : null,
                    angle: mode === "gradient" ? (angle.value ? angle.valueAsNumber : null) : 90
                },
                permissions: Object.fromEntries(permissions.map(row => {
                    const key = row.dataset.rolePermission;
                    return [key, Number(fields[key].value)];
                }))
            };
        }

        function setIcon(key) {
            const choice = icons.find(button => button.dataset.roleIcon === key) || icons[0];
            roleIcon = choice.dataset.roleIcon || null;
            icons.forEach(button => button.setAttribute("aria-pressed", String(button === choice)));
            currentIcon.dataset.roleIconCurrent = choice.dataset.roleIcon;
            currentIcon.replaceChildren(choice.querySelector("svg").cloneNode(true), choice.title);
        }

        function showIcons(open) {
            iconPanel.hidden = !open;
            iconToggle.setAttribute("aria-expanded", String(open));
            if (open) {
                const choice = iconPanel.querySelector('[aria-pressed="true"]');
                icons.forEach(button => button.tabIndex = button === choice ? 0 : -1);
                choice.focus({ preventScroll: true });
                iconPanel.scrollIntoView({ block: "nearest" });
            }
        }

        function showAppearance(draft) {
            const look = draft.appearance;
            const gradient = mode === "gradient";
            modes.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.roleColourMode === mode)));
            find(".roles-stops").hidden = mode === "default";
            color.labels[0].textContent = gradient ? "Start colour" : "Hex colour";
            endColor.closest(".roles-colour-field").hidden = !gradient;
            find(".roles-angle").hidden = !gradient;
            for (const input of [color, endColor]) {
                const value = input.value.trim();
                const valid = validColour(value);
                input.setAttribute("aria-invalid", String(!valid));
                input.previousElementSibling.style.setProperty("--swatch-colour", valid ? value : "#f8f5f0");
            }
            angle.setAttribute("aria-invalid", String(gradient && !validAngle(look.angle)));
            if (validAngle(look.angle)) find(".roles-angle svg").style.transform = "rotate(" + look.angle + "deg)";
            preview.textContent = labelOf(selected);
            decorate(preview, look);
        }

        function validation(role, priorities) {
            const { name, priority: number, appearance: look } = view(role);
            if (!name.trim()) return [roleName, "Enter a role name."];
            if (role !== everyone && /^everyone$/i.test(name.trim())) return [roleName, "Everyone is reserved."];
            if (role !== everyone && !validPriority(number)) {
                return [priority, "Choose a whole priority from 1 to 255."];
            }
            if (priorities.get(number) > 1) return [priority, "Priority " + number + " is shared. Give each role a unique priority."];
            if (look.color !== null && !validColour(look.color)) return [color, "Use a six-digit hex colour, such as #B44826."];
            if (look.endColor !== null && !validColour(look.endColor)) return [endColor, "Use a six-digit end colour, such as #8034B5."];
            if (!validAngle(look.angle)) return [angle, "Choose a whole angle from 0 to 359 degrees."];
        }

        function updateSaveBar() {
            const wasDirty = !apply.hidden;
            const hasDrafts = dirty();
            apply.hidden = !hasDrafts;
            if (hasDrafts !== wasDirty) {
                container.dispatchEvent(new CustomEvent("omexi:role-draft", { detail: { dirty: hasDrafts } }));
            }
            discard.textContent = drafts.size > 1 ? "Discard all" : "Discard";
            const priorities = new Map();
            for (const role of roles) {
                const number = priorityOf(role);
                priorities.set(number, 1 + (priorities.get(number) || 0));
            }
            const problem = validation(selected, priorities);
            roleName.setAttribute("aria-invalid", String(problem?.[0] === roleName));
            priority.setAttribute("aria-invalid", String(problem?.[0] === priority));
            const other = !problem && [...drafts.keys()].find(role => validation(role, priorities));
            review.hidden = !other;
            review.onclick = other ? () => {
                edit(other);
                validation(other, priorities)?.[0].focus();
            } : null;
            save.disabled = Boolean(!drafts.size || problem || other);
            find(".roles-apply p").textContent = problem ? problem[1]
                : other ? "Check “" + labelOf(other) + "” before saving."
                : drafts.size === 1 ? "Unsaved changes in 1 role" : "Unsaved changes in " + drafts.size + " roles";
        }

        function updateForm() {
            error.textContent = "";
            const draft = readForm();
            const priorityChanged = view(selected).priority !== draft.priority;
            const basic = selected === everyone;
            const original = selected.appearance || defaultAppearance;
            const changed = !selected.id || draft.name.trim() !== selected.name || draft.priority !== selected.priority ||
                Object.keys(draft.permissions).some(key => draft.permissions[key] !== selected.permissions[key]) ||
                Object.keys(draft.appearance).some(key => draft.appearance[key] !== original[key]);
            if (changed) drafts.set(selected, draft);
            else drafts.delete(selected);
            showAppearance(draft);
            updateSelection(priorityChanged);
            updateSaveBar();
            membersButton.disabled = changed;
            membersButton.title = changed ? "Save this role before managing members" : "View role members";
            membersButton.querySelector("span").textContent = "Members" + (selected.id ? " · " + selected.member_count : "");
            remove.disabled = changed;

            // A grant from Everyone survives even an explicit deny. Other assigned
            // roles can grant additional access beyond this two-role preview.
            const baseline = view(everyone).permissions;
            const granted = key => draft.permissions[key] === 1 || (!basic && baseline[key] === 1);
            for (const row of permissions) {
                const key = row.dataset.rolePermission;
                const effect = row.querySelector("[data-role-effect]");
                const chatPermission = chatKeys.has(key);
                const baseGrant = !basic && draft.permissions[key] !== 1 && baseline[key] === 1;
                const needs = granted(key) && chatPermission && !granted("read_messages") ? "Requires Read messages"
                : granted(key) && (key === "reply" || key === "attach_code") && !granted("send_messages") ? "Requires Send messages" : "";
                effect.textContent = [baseGrant ? "Granted by Everyone" : "", needs].filter(Boolean).join(" · ");
                effect.classList.toggle("roles-warning", Boolean(needs || (baseGrant && draft.permissions[key] === -1)));
            }
        }

        function edit(role) {
            clearTimeout(timer);
            queryVersion++;
            showIcons(false);
            selected = role;
            const data = view(role);
            const basic = role === everyone;
            form.hidden = false;
            members.hidden = true;
            roleName.value = data.name;
            priority.value = data.priority ?? "";
            const look = data.appearance || defaultAppearance;
            setIcon(look.icon);
            mode = look.endColor !== null ? "gradient" : look.color !== null ? "solid" : "default";
            color.value = look.color ?? "#AA4824";
            endColor.value = look.endColor ?? "#8444A9";
            angle.value = look.angle ?? "";
            roleName.disabled = priority.disabled = basic;
            priority.title = basic ? "Everyone always has priority 0" : "Choose an unused priority from 1 to 255";
            remove.hidden = basic || !role.id;
            membersButton.hidden = !role.id;
            removeDraft.hidden = Boolean(role.id);
            find(".roles-about").textContent = basic
                ? "Every member gets this role automatically. New roles inherit these permissions. The owner always has full access."
                : "New roles inherit from Everyone. Any role can grant access. To limit a permission, turn it off for Everyone first.";
            for (const row of permissions) {
                const key = row.dataset.rolePermission;
                fields[key].value = String(data.permissions[key] || 0);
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
                    if (destroyed) return;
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
            decorate(find(".roles-members h3"), selected.appearance);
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
        filter.addEventListener("input", updateList);
        select.addEventListener("change", () => {
            const role = roles.find(item => keyOf(item) === select.value);
            if (role) edit(role);
        });
        create.addEventListener("click", () => {
            if (roles.length >= 256) return;
            const next = firstFreePriority();
            if (next === null) return;
            const role = { localKey: "draft-" + ++draftNumber, name: "", priority: next, permissions: {}, appearance: defaultAppearance };
            roles.push(role);
            edit(role);
            roleName.focus();
        });
        removeDraft.addEventListener("click", () => {
            if (selected.id) return;
            roles = roles.filter(role => role !== selected);
            drafts.delete(selected);
            edit([...drafts.keys()].at(-1) || everyone);
            create.focus();
        });
        modes.forEach(button => button.addEventListener("click", () => {
            mode = button.dataset.roleColourMode;
            updateForm();
        }));
        iconToggle.addEventListener("click", () => showIcons(iconPanel.hidden));
        find(".roles-icon-picker").addEventListener("keydown", event => {
            if (iconPanel.hidden) return;
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                showIcons(false);
                iconToggle.focus();
                return;
            }
            const index = icons.indexOf(event.target);
            if (index < 0) return;
            const next = {
                ArrowLeft: index - 1, ArrowUp: index - 1,
                ArrowRight: index + 1, ArrowDown: index + 1,
                Home: 0, End: icons.length - 1
            }[event.key];
            if (next === undefined) return;
            event.preventDefault();
            const target = icons[(next + icons.length) % icons.length];
            event.target.tabIndex = -1;
            target.tabIndex = 0;
            target.focus();
        });
        icons.forEach(button => button.addEventListener("click", () => {
            setIcon(button.dataset.roleIcon);
            updateForm();
            showIcons(false);
            iconToggle.focus();
        }));
        for (const input of [color, endColor]) {
            const swatch = input.previousElementSibling;
            swatch.addEventListener("click", () => window.omexiColourPicker.openField(swatch, input));
        }
        form.addEventListener("input", updateForm);
        form.addEventListener("submit", event => {
            event.preventDefault();
            if (save.disabled) return;
            void write(async () => {
                const changed = [...drafts.keys()];
                const batch = changed.map(role => {
                    const draft = drafts.get(role);
                    return { ...draft, name: draft.name.trim(), ...(role.id && { id: role.id }) };
                });
                const result = await api.saveRoles(scope, id, batch);
                if (destroyed) return;
                changed.forEach((role, index) => Object.assign(role, result.roles[index]));
                drafts.clear();
                edit(selected);
            });
        });
        discard.addEventListener("click", () => {
            drafts.clear();
            roles = roles.filter(role => role.id);
            edit(selected.id ? selected : everyone);
        });
        remove.addEventListener("click", () => {
            if (!selected.id || selected === everyone) return;
            confirmation = ask("Delete “" + selected.name + "”?", "Members will lose permissions granted only by this role. This can’t be undone.", "Delete role", () => {
                void write(async () => {
                    await api.deleteRole(scope, id, selected.id);
                    if (destroyed) return;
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

        async function load() {
            retry.hidden = true;
            status.textContent = "Loading roles…";
            try {
                const result = await api.getRoles(scope, id);
                if (destroyed) return;
                roles = result.roles.sort((a, b) => b.priority - a.priority);
                everyone = roles.find(role => role.priority === 0);
                ownerId = result.owner_id;
                loading.hidden = true;
                body.hidden = false;
                edit(roles[0]);
            } catch (reason) {
                if (destroyed) return;
                body.hidden = true;
                loading.hidden = false;
                status.textContent = reason.message || "Could not load roles.";
                retry.hidden = false;
            }
        }

        retry.addEventListener("click", load);
        container.append(editor);
        void load();
        return { dirty, busy: () => busy, destroy };
    }

    let memberRolePanel;

    function renderMemberPermissions(panel, role) {
        panel.dialog.querySelector("h2").textContent = role.name + " permissions";
        const content = panel.dialog.querySelector(".member-role-permissions-scroll");
        const scrollTop = content.scrollTop;
        const sections = document.createDocumentFragment();
        for (const [category, rows] of permissionSections(panel.server)) {
            const section = document.createElement("section");
            const heading = document.createElement("h3");
            heading.textContent = category;
            const list = document.createElement("ul");
            for (const [key, label] of rows) {
                const decision = role.permissions?.[key];
                if (decision !== 1 && decision !== -1) continue;
                const item = document.createElement("li");
                const name = document.createElement("span");
                name.textContent = label;
                const effect = document.createElement("strong");
                effect.dataset.rolePermissionEffect = decision === 1 ? "grant" : "deny";
                effect.textContent = decision === 1 ? "Granted" : "Denied";
                item.append(name, effect);
                list.append(item);
            }
            if (!list.childElementCount) continue;
            section.append(heading, list);
            sections.append(section);
        }
        if (!sections.childElementCount) {
            const empty = document.createElement("p");
            empty.textContent = "This role has no explicit permissions.";
            sections.append(empty);
        }
        content.replaceChildren(sections);
        content.scrollTop = scrollTop;
    }

    function openMemberPermissions(row, role) {
        if (memberRolePanel?.dialog.open) return;
        const dialog = document.createElement("dialog");
        dialog.className = "server-dialog member-role-permissions";
        dialog.setAttribute("aria-labelledby", "member-role-permissions-title");
        dialog.innerHTML = `<header class="server-dialog-header">
            <h2 id="member-role-permissions-title"></h2>
            <button type="button" class="group-editor-icon-button" aria-label="Close role permissions" autofocus>${closeIcon}</button>
        </header>
        <div class="member-role-permissions-scroll" tabindex="0" aria-label="Permissions by category"></div>`;
        const panel = {
            dialog, row,
            roster: row.closest("[data-groups-side], [data-server-member-pane]"),
            memberId: row.dataset.profileId,
            server: row.classList.contains("server-member")
        };
        memberRolePanel = panel;
        renderMemberPermissions(panel, role);
        dialog.querySelector("button").addEventListener("click", () => dialog.close());
        dialog.addEventListener("click", event => {
            if (event.target === dialog) dialog.close();
        });
        dialog.addEventListener("close", () => {
            if (memberRolePanel === panel) memberRolePanel = undefined;
            dialog.remove();
            const row = panel.row.isConnected ? panel.row : panel.roster?.querySelector(
                `.groups-member[data-profile-id="${CSS.escape(panel.memberId)}"]`
            );
            const opener = row?.querySelector(".groups-member-role") || row?.querySelector(".groups-member-open");
            if (opener?.getClientRects().length && !opener.closest("[inert]")) {
                opener.focus({ preventScroll: true });
            } else {
                panel.roster?.closest("#server-workspace, .dm-panel")
                    ?.querySelector('[data-server-member-toggle], [data-dm-pane-toggle="details"]')
                    ?.focus({ preventScroll: true });
            }
        }, { once: true });
        document.body.append(dialog);
        dialog.showModal();
    }

    const badgeRoles = new WeakMap();
    function paintMember(row, role) {
        if (!row?.querySelector(".groups-member-body")) return;
        let badge = row.querySelector(":scope > .groups-member-role");
        const panel = memberRolePanel;
        const viewingRole = panel?.dialog.open && panel.memberId === row.dataset.profileId &&
            panel.roster === row.closest("[data-groups-side], [data-server-member-pane]");
        if (!role) {
            badge?.remove();
            if (viewingRole) {
                panel.row = row;
                panel.dialog.close();
            }
            return;
        }
        if (!badge) {
            badge = document.createElement("button");
            badge.type = "button";
            badge.className = "groups-member-role";
            badge.setAttribute("aria-haspopup", "dialog");
            badge.addEventListener("click", event => {
                event.stopPropagation();
                openMemberPermissions(row, badgeRoles.get(badge));
            });
            row.append(badge);
        }
        badgeRoles.set(badge, role);
        badge.textContent = role.name;
        badge.title = role.name + " permissions";
        badge.setAttribute("aria-label", "View " + role.name + " permissions");
        decorate(badge, role.appearance);
        if (viewingRole) {
            panel.row = row;
            renderMemberPermissions(panel, role);
        }
    }

    window.omexiRoles = Object.freeze({ mount, decorate, paintMember });
})();
