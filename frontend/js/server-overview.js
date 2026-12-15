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
        const roles = document.getElementById("manage-roles-button").content.firstElementChild.cloneNode(true);
        dialog.querySelector("h2").after(roles);
        roles.addEventListener("click", () => {
            if (server?.is_owner) window.omexiRoles.open({ scope: "servers", id: server.id, name: server.name }, roles);
        });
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
        const closes = dialog.querySelectorAll("[data-server-settings-close]");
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

        function closeSettings() {
            formRevision++;
            draft = null;
            saving = false;
            window.omexiColourPicker.dismissWithin(dialog);
            dialog.close();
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
                server = next;
            }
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
            submit.disabled = saving || !valid || !(dirty || changed);
        }

        function lock(value) {
            saving = value;
            roles.disabled = value;
            for (const control of [...checkboxes, ...closes]) control.disabled = value;
            editor.setLocked(value);
            submit.disabled = value;
        }

        async function openSettings() {
            if (!server?.is_owner || dialog.open) return;
            const revision = ++formRevision;
            draft = null;
            lock(false);
            formStatus.textContent = "Loading server settings…";
            formContent.hidden = formError.hidden = submit.disabled = true;
            dialog.showModal();
            try {
                const result = await api.getServerOverview(server.id);
                if (revision !== formRevision) return;
                draft = result;
                for (const item of checkboxes) item.checked = result.settings.visible.includes(item.value);
                formContent.hidden = false;
                formStatus.textContent = "";
                editor.load(result.settings.background);
            } catch (error) {
                if (revision === formRevision) formStatus.textContent = error.message || "Could not load server settings.";
            }
        }

        refreshButton.addEventListener("click", refresh);
        workspace.querySelector("[data-server-settings]").addEventListener("click", openSettings);
        for (const button of closes) button.addEventListener("click", closeSettings);
        for (const item of checkboxes) item.addEventListener("change", updatePreview);
        editor.connect(updatePreview);
        dialog.addEventListener("cancel", (event) => {
            event.preventDefault();
            if (!saving) closeSettings();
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
                closeSettings();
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
        return { sync, refresh, openSettings };
    }

    window.omexiServerOverview = Object.freeze({ mount });
})();
