(() => {
    "use strict";

    function mount({ workspace, paintIcon }) {
        const api = window.omexiApi;
        const backgrounds = window.omexiGroupChatBackground;
        const template = document.getElementById("server-overview-content");
        const page = workspace.querySelector("[data-server-overview]");
        const status = page.querySelector("[data-server-overview-status]");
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
                    time.textContent = date.toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" });
                } else {
                    element.querySelector("dd").textContent = value.toLocaleString();
                }
            }
            target.replaceChildren(card);
        }

        function display(result) {
            paint(content, result);
            page.toggleAttribute("data-custom-background", Boolean(result.settings.background));
            backgrounds.apply(page, result.settings.background);
            status.textContent = "";
        }

        async function refresh() {
            if (page.hidden || !server) return;
            const revision = ++pageRevision;
            refreshButton.disabled = true;
            if (!content.firstChild) status.textContent = "Loading statistics…";
            try {
                const result = await api.getServerOverview(server.id);
                if (revision === pageRevision) display(result);
            } catch (error) {
                if (revision === pageRevision) status.textContent = error.message || "Could not load statistics. Try refreshing.";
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
                    moderation ??= window.omexiServerModeration.mount(moderationPanel, server);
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
            const sections = window.omexiServerModeration.pages(server);
            if (server.is_owner) sections.unshift("overview", "roles");
            const name = server.is_owner ? "Server settings" : sections.length > 1 ? "Server moderation" : "Server rules";
            title.textContent = name;
            closeButton.setAttribute("aria-label", "Close " + name.toLowerCase());
            tabs.showTabs(sections);
            return sections;
        }

        function openSettings(id = "overview", trigger = document.activeElement, userId) {
            if (!server || dialog.open) return;
            opener = trigger;
            const sections = syncTabs();
            tabs.select(sections.includes(id) ? id : "rules", userId);
            dialog.showModal();
            dialog.querySelector('[role="tab"][aria-selected="true"]:not([hidden])')?.focus({ preventScroll: true });
        }

        function refreshModeration(serverId) {
            if (!dialog.open || server?.id !== serverId) return;
            if (!syncTabs().includes(activeTab)) tabs.select("rules");
            else void moderation?.refresh();
        }

        // Overview is a permanent page. It has no channel ID, chat history or invite.
        function sync(next, active, count) {
            const changed = next?.id !== server?.id;
            const show = Boolean(next && active);
            const opened = show && (changed || page.hidden);
            if (changed) {
                if (dialog.open) closeSettings();
                content.replaceChildren();
                page.removeAttribute("data-custom-background");
                backgrounds.apply(page, null);
            }
            server = next;
            page.hidden = refreshButton.hidden = !show;
            empty.hidden = count > 0;
            if (!show) {
                pageRevision++;
                return;
            }
            empty.querySelector("[data-server-empty-copy]").textContent = server.is_owner || server.permissions?.create_channels
                ? "Create a channel to start a conversation with your members."
                : "New channels will appear in the sidebar when they’re created.";
            if (opened) page.scrollTop = 0;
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
                pageRevision++;
                refreshButton.disabled = false;
                display(result);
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
