(() => {
    const dialog = document.getElementById("server-dialog");
    const api = window.omexiApi;
    if (!dialog || !api) return;

    const rails = document.querySelectorAll("[data-server-list]");
    const panels = new Map(Array.from(dialog.querySelectorAll("[data-server-panel]"), (panel) => [panel.dataset.serverPanel, panel]));
    const heading = document.getElementById("server-dialog-title");
    const closeButton = dialog.querySelector("[data-server-close]");
    const role = dialog.querySelector("[data-server-role]");
    const invite = dialog.querySelector("[data-server-invite]");
    const inviteCode = document.getElementById("server-invite-code");
    const copyStatus = dialog.querySelector("[data-server-copy-status]");
    const titles = { choose: "Add a server", create: "Create a server", join: "Join a server" };
    let servers = new Map();
    let listRevision = 0;
    let dialogRevision = 0;
    let activePanel = "choose";
    let opener;
    let openerRail;

    function renderRails() {
        rails.forEach((rail) => {
            const focused = rail.contains(document.activeElement) ? document.activeElement.dataset.serverId : null;
            const items = document.createDocumentFragment();
            let matchingButton;
            for (const server of servers.values()) {
                const item = document.createElement("li");
                const button = document.createElement("button");
                const words = server.name.match(/[\p{L}\p{N}]+/gu) || [server.name];
                button.type = "button";
                button.className = "server-orb server-orb--joined";
                button.dataset.serverId = server.id;
                button.title = server.name;
                button.setAttribute("aria-label", server.name);
                button.setAttribute("aria-haspopup", "dialog");
                button.setAttribute("aria-controls", dialog.id);
                button.textContent = words.slice(0, 2).map((word) => Array.from(word)[0]).join("").toLocaleUpperCase();
                item.append(button);
                items.append(item);
                if (button.dataset.serverId === focused) matchingButton = button;
            }
            rail.replaceChildren(items);
            matchingButton?.focus();
        });
    }

    async function refreshServers() {
        const revision = ++listRevision;
        try {
            const result = await api.getServers();
            if (revision !== listRevision) return;
            servers = new Map(result.servers.map((server) => [String(server.id), server]));
            renderRails();
        } catch {
            // A temporary connection failure should keep the current rail visible.
        }
    }

    function selectPanel(name, server) {
        activePanel = name;
        for (const [key, panel] of panels) panel.hidden = key !== name;
        heading.textContent = name === "details" ? server.name : titles[name];
        if (name === "details") {
            role.textContent = server.is_owner ? "Owner" : "Member";
            inviteCode.value = server.invite_code || "";
            invite.hidden = !inviteCode.value;
            copyStatus.hidden = true;
        }
        if (dialog.open) focusPanel();
    }

    function focusPanel() {
        const focusTarget = panels.get(activePanel).querySelector("input:not([readonly]), [data-server-panel-target]");
        (focusTarget || closeButton).focus();
    }

    function openDialog(name, button, server) {
        if (dialog.open) return;
        dialogRevision += 1;
        opener = button;
        openerRail = button.closest(".server-rail");
        for (const form of dialog.querySelectorAll("form")) {
            form.reset();
            form.querySelector("[data-server-error]").hidden = true;
        }
        selectPanel(name, server);
        dialog.showModal();
        focusPanel();
    }

    for (const button of document.querySelectorAll("[data-server-open]")) {
        button.addEventListener("click", () => openDialog(button.dataset.serverOpen, button));
    }
    rails.forEach((rail) => {
        rail.addEventListener("click", (event) => {
            const button = event.target.closest("[data-server-id]");
            const server = servers.get(button?.dataset.serverId);
            if (server) openDialog("details", button, server);
        });
    });
    for (const button of dialog.querySelectorAll("[data-server-panel-target]")) {
        button.addEventListener("click", () => selectPanel(button.dataset.serverPanelTarget));
    }
    closeButton.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => {
        if (opener?.isConnected) {
            opener.focus();
        } else {
            const replacement = openerRail?.querySelector(`[data-server-id="${opener?.dataset.serverId}"]`);
            (replacement || openerRail?.querySelector("[data-server-open]"))?.focus();
        }
    });

    for (const form of dialog.querySelectorAll("form")) {
        const action = form.dataset.serverPanel;
        const submit = form.querySelector('button[type="submit"]');
        const status = form.querySelector("[data-server-error]");
        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            if (submit.disabled) return;
            const revision = dialogRevision;
            status.hidden = true;
            submit.disabled = true;
            try {
                const data = new FormData(form);
                const result = action === "create" ? await api.createServer(data.get("name")) : await api.joinServer(data.get("invite"));
                const server = result.server;
                listRevision += 1;
                servers.set(String(server.id), server);
                renderRails();
                if (dialog.open && revision === dialogRevision && activePanel === action) selectPanel("details", server);
            } catch (error) {
                if (dialog.open && revision === dialogRevision) {
                    status.textContent = error.message || "The request could not be completed. Try again.";
                    status.hidden = false;
                }
            } finally {
                submit.disabled = false;
            }
        });
    }
    dialog.querySelector("[data-server-copy]").addEventListener("click", async () => {
        try {
            await navigator.clipboard.writeText(inviteCode.value);
            copyStatus.textContent = "Invite code copied.";
        } catch {
            inviteCode.select();
            copyStatus.textContent = "Invite code selected. Press Ctrl+C to copy it.";
        }
        copyStatus.hidden = false;
    });

    window.addEventListener("online", refreshServers);
    void refreshServers();
})();
