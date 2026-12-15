(() => {
    "use strict";

    const dateLabel = timestamp => new Date(timestamp).toLocaleDateString([], {
        day: "numeric", month: "long", year: "numeric"
    });
    const personalLabel = {
        members: n => `You’re friends with ${n.toLocaleString()} ${n === 1 ? "member" : "members"}.`,
        online: n => n === 1 ? "1 of your friends is online." : `${n.toLocaleString()} of your friends are online.`,
        channels: n => `You’ve posted in ${n.toLocaleString()} ${n === 1 ? "channel" : "channels"}.`,
        messages: n => `You’ve sent ${n.toLocaleString()} ${n === 1 ? "message" : "messages"}.`,
        created_at: timestamp => `You joined on ${dateLabel(timestamp)}.`
    };

    // Each line occupies the same grid cell. Even a wrapped date at small widths
    // cannot shift the card away from the pointer as the line appears.
    function connectStats(content, bar, personal) {
        bar.replaceChildren();
        let current;
        function show(stat, line) {
            current?.removeAttribute("data-inspected");
            bar.querySelector(".is-current")?.classList.remove("is-current");
            current = stat;
            stat?.setAttribute("data-inspected", "");
            line?.classList.add("is-current");
        }
        for (const stat of content.querySelectorAll("[data-overview-stat]")) {
            const key = stat.dataset.overviewStat;
            if (!Number.isFinite(personal?.[key])) continue;
            const line = document.createElement("span");
            line.id = "server-personal-" + key;
            line.textContent = personalLabel[key](personal[key]);
            bar.append(line);
            stat.tabIndex = 0;
            stat.setAttribute("aria-describedby", line.id);
            stat.addEventListener("focus", () => show(stat, line));
            stat.addEventListener("pointerenter", () => show(stat, line));
            stat.addEventListener("pointerleave", event => {
                if (event.pointerType === "touch" || current !== stat) return;
                const focused = content.querySelector("[data-overview-stat]:focus-visible");
                if (focused) show(focused, document.getElementById(focused.getAttribute("aria-describedby")));
                else show();
            });
            stat.addEventListener("blur", () => { if (current === stat) show(); });
            stat.addEventListener("click", () => {
                stat.focus({ preventScroll: true });
                show(stat, line);
            });
            stat.addEventListener("keydown", event => {
                if (event.key === "Escape") show();
                else if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    show(stat, line);
                }
            });
        }
    }

    function mount({ workspace, paintIcon }) {
        const api = window.omexiApi;
        const backgrounds = window.omexiGroupChatBackground;
        const template = document.getElementById("server-overview-content");
        const page = workspace.querySelector("[data-server-overview]");
        const status = page.querySelector("[data-server-overview-status]");
        const statBar = page.querySelector("[data-server-stat-bar]");
        const rulesPage = workspace.querySelector("[data-server-rules]");
        const rulesCopy = rulesPage.querySelector("[data-server-rules-copy]");
        const rulesStatus = rulesPage.querySelector("[data-server-rules-status]");
        const content = page.querySelector("[data-server-overview-content]");
        const refreshButton = workspace.querySelector("[data-server-overview-refresh]");
        const empty = page.querySelector("[data-server-overview-empty]");
        const dialog = document.getElementById("server-settings-dialog");
        const rolesPanel = dialog.querySelector("[data-server-roles]");
        const moderationPanel = dialog.querySelector("[data-server-moderation]");
        const title = dialog.querySelector("h2");
        const closeButton = dialog.querySelector("[data-server-settings-close]");
        const discard = dialog.querySelector("[data-server-settings-discard]");
        const form = dialog.querySelector("form");
        const formContent = dialog.querySelector("[data-server-settings-panel]");
        const formStatus = dialog.querySelector("[data-server-settings-status]");
        const formError = dialog.querySelector("[data-server-settings-error]");
        const checkboxes = [...form.querySelectorAll('[name="show"]')];
        const submit = form.querySelector('[type="submit"]');
        const preview = dialog.querySelector(".server-overview-preview");
        const editor = backgrounds.mount(dialog.querySelector("[data-server-overview-background]"), {
            idPrefix: "server-overview", preview
        });
        let roles, moderation, activeTab, opener;
        let server;
        let displayedRules;
        let pageRevision = 0;
        let formRevision = 0;
        let draft;
        let saving = false;

        function paint(target, { stats, settings }) {
            const card = template.content.cloneNode(true);
            paintIcon(card.querySelector("[data-overview-icon]"), server.name, server.icon_url);
            card.querySelector("[data-overview-name]").textContent = server.name;
            for (const element of card.querySelectorAll("[data-overview-stat]")) {
                const key = element.dataset.overviewStat;
                const value = stats[key];
                if (!settings.visible.includes(key) || !Number.isFinite(value)) {
                    element.remove();
                } else if (key === "created_at") {
                    const date = new Date(value);
                    const time = element.querySelector("time");
                    time.dateTime = date.toISOString();
                    time.textContent = dateLabel(value);
                } else {
                    element.querySelector("dd").textContent = value.toLocaleString();
                }
            }
            target.replaceChildren(card);
        }

        function setBackground(target, background) {
            target.toggleAttribute("data-custom-background", Boolean(background));
            backgrounds.apply(target, background);
            if (target === rulesPage) {
                const grid = background?.pattern === "grid" && Boolean(target.style.backgroundImage);
                target.toggleAttribute("data-rule-grid-background", grid);
                target.style.setProperty("--rule-grid-image", grid ? target.style.backgroundImage : "");
                if (grid) target.style.backgroundImage = "";
            }
        }

        function display(result) {
            paint(content, result);
            connectStats(content, statBar, result.personal);
            setBackground(page, result.settings.background);
            status.textContent = "";
        }

        function displayRules(result) {
            // A save and its socket notification can arrive in either order.
            // Compare the layout too, since moving a box leaves its text intact.
            const key = JSON.stringify(result.blocks ?? result.rules);
            if (key !== displayedRules) {
                if (Array.isArray(result.blocks)) window.omexiRuleFormat.renderBlocks(rulesCopy, result.blocks);
                else window.omexiRuleFormat.render(rulesCopy, result.rules);
                displayedRules = key;
            }
            if ("background" in result) setBackground(rulesPage, result.background);
            rulesStatus.textContent = "";
        }

        function rulesSaved(serverId, result) {
            if (server?.id !== serverId || rulesPage.hidden) return;
            // The PATCH response is authoritative even if the socket is offline.
            // Prevent an older GET from restoring the previous arrangement.
            pageRevision++;
            refreshButton.disabled = false;
            displayRules(result);
        }

        async function refresh() {
            if (!server || (page.hidden && rulesPage.hidden)) return;
            const reading = !rulesPage.hidden;
            const message = reading ? rulesStatus : status;
            const revision = ++pageRevision;
            refreshButton.disabled = true;
            if (reading ? !rulesCopy.textContent : !content.firstChild) {
                message.textContent = reading ? "Loading rules…" : "Loading statistics…";
            }
            try {
                const result = await (reading ? api.getServerRules(server.id) : api.getServerOverview(server.id));
                if (revision !== pageRevision) return;
                if (reading) displayRules(result);
                else display(result);
            } catch (error) {
                if (revision === pageRevision) message.textContent = error.message || "Could not load this page. Try refreshing.";
            } finally {
                if (revision === pageRevision) refreshButton.disabled = false;
            }
        }

        const tabs = window.omexiSpaceSettings.mount(dialog, {
            scope: "server",
            panelFor: id => id === "overview" ? form : id === "roles" ? rolesPanel : moderationPanel,
            busy: () => saving || roles?.busy() || moderation?.busy(),
            onSelect(id, userId) {
                activeTab = id;
                if (id === "overview") {
                    if (!draft) void loadSettings();
                } else if (id === "roles") {
                    roles ??= window.omexiRoles.mount(rolesPanel, { scope: "servers", id: server.id, name: server.name });
                } else {
                    moderation ??= window.omexiServerModeration.mount(moderationPanel, server, rulesSaved);
                    moderation.show(id, userId);
                }
            },
            dismiss: closeSettings
        });
        rolesPanel.addEventListener("omexi:role-draft", event => tabs.mark("roles", event.detail.dirty));
        moderationPanel.addEventListener("input", () => tabs.mark("rules", moderation?.dirty()));

        function closeSettings() {
            formRevision++;
            draft = null;
            activeTab = null;
            saving = false;
            window.omexiColourPicker.dismissWithin(dialog);
            roles?.destroy();
            moderation?.destroy();
            roles = moderation = null;
            tabs.reset();
            dialog.close();
            if (opener?.isConnected) opener.focus({ preventScroll: true });
            opener = null;
        }

        function syncTabs() {
            const sections = window.omexiServerModeration.pages(server).filter(id => server.is_owner || id !== "rules");
            if (server.is_owner) sections.unshift("overview", "roles");
            const name = server.is_owner ? "Server settings" : "Server moderation";
            title.textContent = name;
            closeButton.setAttribute("aria-label", "Close " + name.toLowerCase());
            tabs.showTabs(sections);
            return sections;
        }

        function openSettings(id = "overview", trigger = document.activeElement, userId) {
            if (!server || dialog.open) return;
            const sections = syncTabs();
            if (!sections.length) return;
            opener = trigger;
            tabs.select(sections.includes(id) ? id : sections[0], userId);
            dialog.showModal();
            dialog.querySelector('[role="tab"][aria-selected="true"]:not([hidden])')?.focus({ preventScroll: true });
        }

        function refreshModeration(serverId) {
            if (!dialog.open || server?.id !== serverId) return;
            const sections = syncTabs();
            if (!sections.length) closeSettings();
            else if (!sections.includes(activeTab)) tabs.select(sections[0]);
            else void moderation?.refresh();
        }

        // Both permanent pages use the chat area without subscribing to a channel.
        function sync(next, section, count) {
            const changed = next?.id !== server?.id;
            const active = section === "rules" ? rulesPage : section === "overview" ? page : null;
            const opened = active && (changed || active.hidden);
            if (changed) {
                if (dialog.open) closeSettings();
                content.replaceChildren();
                statBar.replaceChildren();
                window.omexiRuleFormat.clear(rulesCopy);
                displayedRules = undefined;
                rulesStatus.textContent = status.textContent = "";
                setBackground(page, null);
                setBackground(rulesPage, null);
            }
            server = next;
            page.hidden = active !== page;
            rulesPage.hidden = active !== rulesPage;
            refreshButton.hidden = !active;
            empty.hidden = count > 0;
            if (!active) {
                pageRevision++;
                return;
            }
            refreshButton.title = section === "rules" ? "Refresh rules" : "Refresh statistics";
            refreshButton.setAttribute("aria-label", refreshButton.title);
            if (opened) active.scrollTo(0, 0);
            if (active === rulesPage) {
                if (opened) rulesCopy.scrollTo(0, 0);
                else if (refreshButton.disabled) return;
            } else {
                empty.querySelector("[data-server-empty-copy]").textContent = server.is_owner || server.permissions?.create_channels
                    ? "Create a channel to start a conversation with your members."
                    : "New channels will appear in the sidebar when they’re created.";
            }
            void refresh();
        }

        function readSettings() {
            return {
                visible: checkboxes.filter((item) => item.checked).map((item) => item.value),
                background: editor.getChanges().background
            };
        }

        function updatePreview() {
            if (!draft) return;
            const settings = readSettings();
            preview.toggleAttribute("data-custom-background", Boolean(settings.background));
            paint(preview.querySelector("[data-server-overview-content]"), { stats: draft.stats, settings });
            const { dirty, valid } = editor.getChanges();
            const changed = checkboxes.some((item) => item.checked !== draft.settings.visible.includes(item.value));
            formError.hidden = true;
            tabs.mark("overview", dirty || changed);
            discard.parentElement.hidden = !(dirty || changed);
            discard.disabled = saving;
            submit.disabled = saving || !valid || !(dirty || changed);
        }

        function lock(value) {
            saving = value;
            for (const control of [...checkboxes, closeButton, discard]) control.disabled = value;
            editor.setLocked(value);
            submit.disabled = value;
        }

        function resetOverview() {
            for (const item of checkboxes) item.checked = draft.settings.visible.includes(item.value);
            formContent.hidden = false;
            formStatus.textContent = "";
            editor.load(draft.settings.background);
        }

        async function loadSettings() {
            const revision = ++formRevision;
            lock(false);
            formStatus.textContent = "Loading server settings…";
            formContent.hidden = formError.hidden = discard.parentElement.hidden = true;
            submit.disabled = discard.disabled = true;
            form.scrollTop = 0;
            try {
                const result = await api.getServerOverview(server.id);
                if (revision !== formRevision) return;
                draft = result;
                resetOverview();
            } catch (error) {
                if (revision === formRevision) formStatus.textContent = error.message || "Could not load server settings.";
            }
        }

        refreshButton.addEventListener("click", refresh);
        workspace.querySelector("[data-server-settings]").addEventListener("click", event => openSettings("overview", event.currentTarget));
        discard.addEventListener("click", resetOverview);
        for (const item of checkboxes) item.addEventListener("change", updatePreview);
        editor.connect(updatePreview);
        dialog.addEventListener("cancel", (event) => {
            event.preventDefault();
            tabs.requestClose();
        });
        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            if (submit.disabled || !server?.is_owner || !draft) return;
            const revision = formRevision;
            const settings = readSettings();
            lock(true);
            formError.hidden = true;
            try {
                const result = await api.updateServerOverview(server.id, settings);
                if (revision !== formRevision) return;
                if (!page.hidden) {
                    pageRevision++;
                    refreshButton.disabled = false;
                    display(result);
                }
                if (!rulesPage.hidden) setBackground(rulesPage, result.settings.background);
                lock(false);
                draft = result;
                resetOverview();
            } catch (error) {
                if (revision !== formRevision) return;
                lock(false);
                formError.textContent = error.message || "Could not save the overview.";
                formError.hidden = false;
            }
        });
        window.addEventListener("omexi:server-overview-changed", ({ detail }) => {
            if (detail.serverId === server?.id) void refresh();
        });
        return { sync, refresh, openSettings, refreshModeration };
    }

    window.omexiServerOverview = Object.freeze({ mount });
})();
