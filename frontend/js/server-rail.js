(() => {
    "use strict";

    const dialog = document.getElementById("server-dialog");
    const workspace = document.getElementById("server-workspace");
    const api = window.omexiApi;
    if (!dialog || !workspace || !api) return;

    const rails = document.querySelectorAll("[data-server-list]");
    const workspaceView = workspace.closest(".view");
    const title = document.getElementById("server-workspace-title");
    const setupForm = workspace.querySelector("[data-server-setup]");
    const nameField = setupForm.elements.name;
    const iconField = document.getElementById("server-create-icon");
    const iconPreview = workspace.querySelector("[data-server-icon-preview]");
    const removeIcon = workspace.querySelector("[data-server-remove-icon]");
    const channelField = setupForm.elements.channel;
    const channelChoice = setupForm.elements.channel_choice;
    const customChannel = workspace.querySelector("[data-server-custom-channel]");
    const back = workspace.querySelector("[data-server-step-back]");
    const next = workspace.querySelector("[data-server-step-next]");
    const cancel = workspace.querySelector("[data-server-cancel]");
    const setupError = workspace.querySelector("[data-server-setup-error]");
    const details = workspace.querySelector("[data-server-space-info]");
    const invite = workspace.querySelector("[data-server-invite]");
    const inviteCode = document.getElementById("server-invite-code");
    const copyStatus = workspace.querySelector("[data-server-copy-status]");
    const members = workspace.querySelector("[data-server-member-pane]");
    const memberList = members.querySelector("[data-server-member-list]");
    const memberStatus = members.querySelector("[data-server-member-status]");
    const moreMembers = members.querySelector("[data-server-more-members]");
    const joinForm = dialog.querySelector('[data-server-panel="join"]');
    const joinError = joinForm.querySelector("[data-server-error]");
    const joinSubmit = joinForm.querySelector('button[type="submit"]');
    const steps = ["name", "icon", "channel"];

    let servers = new Map();
    let selectedServer = null;
    let draft = null;
    let lastView = "home";
    let listRevision = 0;
    let memberRevision = 0;
    let memberCursor = null;
    let dialogRevision = 0;
    let dialogTrigger;

    function initials(name) {
        const words = name.match(/[\p{L}\p{N}]+/gu) || [name];
        return words.slice(0, 2).map((word) => Array.from(word)[0]).join("").toLocaleUpperCase();
    }

    function paintIcon(element, name, source) {
        const label = initials(name);
        element.textContent = label;
        if (!source) return;
        const image = document.createElement("img");
        image.alt = "";
        image.src = source;
        image.addEventListener("error", () => {
            if (image.parentElement === element) element.textContent = label;
        }, { once: true });
        element.replaceChildren(image);
    }

    function renderRails() {
        for (const rail of rails) {
            const activeId = rail.contains(document.activeElement) ? document.activeElement.dataset.serverId : null;
            const items = document.createDocumentFragment();
            let nextFocus;
            for (const server of servers.values()) {
                const item = document.createElement("li");
                const button = document.createElement("button");
                button.type = "button";
                button.className = "server-orb server-orb--joined";
                button.dataset.serverId = server.id;
                button.title = server.name;
                button.setAttribute("aria-label", server.name);
                button.setAttribute("aria-controls", workspace.id);
                if (server.id === selectedServer?.id) button.setAttribute("aria-current", "page");
                paintIcon(button, server.name, server.icon_url);
                item.append(button);
                items.append(item);
                if (button.dataset.serverId === activeId) nextFocus = button;
            }
            if (draft && workspaceView.contains(rail)) {
                const item = document.createElement("li");
                const badge = document.createElement("span");
                badge.className = "server-orb server-orb--draft";
                badge.setAttribute("aria-current", "page");
                badge.setAttribute("aria-label", "New server draft");
                item.append(badge);
                items.append(item);
            }
            rail.replaceChildren(items);
            nextFocus?.focus();
        }
        if (draft) renderDraftIcon();
    }

    function updateServerList() {
        renderRails();
        window.dispatchEvent(new CustomEvent("omexi:servers-changed", { detail: { count: servers.size } }));
    }

    async function refreshServers() {
        const revision = ++listRevision;
        try {
            const result = await api.getServers();
            if (revision !== listRevision) return;
            servers = new Map(result.servers.map((server) => [String(server.id), server]));
            updateServerList();
        } catch {
            // Keep the rail while the connection is unavailable.
        }
    }

    function navigate(view) {
        window.dispatchEvent(new CustomEvent("omexi:navigate", { detail: { view } }));
    }

    function enterWorkspace() {
        const activeView = document.querySelector(".view.is-active")?.dataset.view;
        if (activeView && activeView !== "server") lastView = activeView;
        navigate("server");
    }

    function showChannel(name) {
        workspace.querySelector("[data-server-no-channels]").hidden = Boolean(name);
        workspace.querySelector("[data-server-channel]").hidden = !name;
        workspace.querySelector("[data-server-channel-name]").textContent = name || "";
        workspace.querySelector("[data-server-space-channel]").textContent = name ? "#" + name : "Text channels";
    }

    function renderDraftIcon() {
        const name = nameField.value.trim() || "New server";
        title.textContent = name;
        paintIcon(workspace.querySelector("[data-server-workspace-icon]"), name, draft.icon);
        paintIcon(iconPreview, name, draft.icon);
        const badge = workspaceView.querySelector(".server-orb--draft");
        if (badge) paintIcon(badge, name, draft.icon);
    }

    function showSetupError(message) {
        setupError.textContent = message;
        setupError.hidden = !message;
    }

    function updateCustomChannel() {
        const isCustom = channelChoice.value === "custom";
        customChannel.hidden = !isCustom;
        channelField.disabled = !isCustom;
    }

    function showStep(index) {
        draft.step = index;
        renderDraftIcon();
        const step = steps[index];
        for (const element of setupForm.querySelectorAll("[data-server-step]")) {
            element.hidden = element.dataset.serverStep !== step;
        }
        for (const label of setupForm.querySelectorAll("[data-server-step-label]")) {
            if (label.dataset.serverStepLabel === step) label.setAttribute("aria-current", "step");
            else label.removeAttribute("aria-current");
        }
        showSetupError("");
        back.hidden = index === 0;
        next.textContent = step === "channel" ? "Create server" : "Continue";
        if (step === "name") nameField.focus();
        else if (step === "icon") iconField.focus();
        else setupForm.querySelector('[name="channel_choice"]:checked').focus();
    }

    function beginDraft(trigger) {
        if (draft) return;
        draft = { key: crypto.randomUUID(), step: 0, icon: "", iconRevision: 0, returnServer: selectedServer, trigger };
        selectedServer = null;
        memberRevision += 1;
        setupForm.reset();
        updateCustomChannel();
        details.hidden = true;
        members.hidden = true;
        setupForm.hidden = false;
        cancel.hidden = false;
        removeIcon.hidden = true;
        workspace.querySelector("[data-server-role]").textContent = "Setup";
        showChannel("");
        enterWorkspace();
        renderRails();
        showStep(0);
    }

    function resetDraft() {
        draft = null;
        setupForm.reset();
        setupForm.hidden = true;
        cancel.hidden = true;
        cancel.disabled = false;
        next.disabled = false;
        back.disabled = false;
    }

    function cancelDraft() {
        if (!draft || draft.submitting) return;
        const { returnServer, trigger } = draft;
        resetDraft();
        if (returnServer && servers.has(String(returnServer.id))) {
            showServer(servers.get(String(returnServer.id)));
        } else {
            navigate(lastView);
        }
        renderRails();
        const fallback = document.querySelector('.view.is-active [data-server-open="choose"]');
        if (trigger?.isConnected) trigger.focus();
        else fallback?.focus();
    }

    function buildMember(member) {
        const item = document.createElement("li");
        const button = document.createElement("button");
        button.className = "server-member";
        button.type = "button";
        button.dataset.omexiPerson = "";
        button.dataset.profileId = member.id;
        button.dataset.profileUsername = member.username;
        button.dataset.profileName = member.display_name || member.username;
        button.dataset.profileDiscriminator = member.discriminator || "0000";
        button.dataset.profileStatus = member.status_text || "";
        const avatar = document.createElement("span");
        avatar.className = "server-member-avatar";
        avatar.setAttribute("aria-hidden", "true");
        avatar.textContent = initials(button.dataset.profileName);
        const name = document.createElement("span");
        name.textContent = button.dataset.profileName;
        button.append(avatar, name);
        item.append(button);
        return item;
    }

    async function loadMembers(after = 0) {
        if (!selectedServer) return;
        const revision = ++memberRevision;
        const serverId = selectedServer.id;
        moreMembers.hidden = true;
        memberStatus.textContent = "Loading members…";
        memberStatus.hidden = false;
        try {
            const result = await api.getServerMembers(serverId, after);
            if (revision !== memberRevision) return;
            for (const member of result.members) memberList.append(buildMember(member));
            memberCursor = result.next_cursor;
            moreMembers.hidden = memberCursor === null;
            moreMembers.textContent = "More members";
            memberStatus.hidden = true;
        } catch {
            if (revision !== memberRevision) return;
            memberCursor = after;
            moreMembers.hidden = false;
            moreMembers.textContent = "Retry";
            memberStatus.textContent = "Could not load members.";
        }
    }

    function showServer(server) {
        resetDraft();
        selectedServer = server;
        workspace.querySelector("[data-server-role]").textContent = server.is_owner ? "Owner" : "Member";
        title.textContent = server.name;
        paintIcon(workspace.querySelector("[data-server-workspace-icon]"), server.name, server.icon_url);
        inviteCode.value = server.invite_code || "";
        invite.hidden = !server.invite_code;
        copyStatus.hidden = true;
        details.hidden = false;
        showChannel(server.channel?.name);
        members.hidden = false;
        memberList.replaceChildren();
        memberCursor = null;
        enterWorkspace();
        renderRails();
        title.focus();
        void loadMembers();
    }

    function storeServer(server) {
        listRevision += 1;
        servers.set(String(server.id), server);
        updateServerList();
    }

    function setDialogPanel(panel) {
        for (const element of dialog.querySelectorAll("[data-server-panel]")) {
            element.hidden = element.dataset.serverPanel !== panel;
        }
        dialog.querySelector("h2").textContent = panel === "join" ? "Join a server" : "Add a server";
        dialog.querySelector(panel === "join" ? "#server-join-code" : '[data-server-panel-target="create"]').focus();
    }

    function openDialog(trigger) {
        if (dialog.open) return;
        dialogRevision += 1;
        dialogTrigger = trigger;
        joinForm.reset();
        joinError.hidden = true;
        dialog.showModal();
        setDialogPanel("choose");
    }

    function handoffFromDialog() {
        const trigger = dialogTrigger;
        dialogTrigger = null;
        dialog.close();
        return trigger;
    }

    document.querySelectorAll("[data-server-open]").forEach((button) => {
        button.addEventListener("click", () => {
            if (button.dataset.serverOpen === "create") beginDraft(button);
            else openDialog(button);
        });
    });
    for (const rail of rails) {
        rail.addEventListener("click", (event) => {
            const button = event.target.closest("[data-server-id]");
            const server = servers.get(button?.dataset.serverId);
            if (server) showServer(server);
        });
    }
    dialog.querySelectorAll("[data-server-panel-target]").forEach((button) => {
        button.addEventListener("click", () => {
            const target = button.dataset.serverPanelTarget;
            if (target === "create") beginDraft(handoffFromDialog());
            else setDialogPanel(target);
        });
    });
    dialog.querySelector("[data-server-close]").addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => dialogTrigger?.focus());
    joinForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (joinSubmit.disabled) return;
        const revision = dialogRevision;
        joinError.hidden = true;
        joinSubmit.disabled = true;
        try {
            const result = await api.joinServer(joinForm.elements.invite.value);
            storeServer(result.server);
            if (dialog.open && revision === dialogRevision) {
                handoffFromDialog();
                showServer(result.server);
            }
        } catch (error) {
            if (dialog.open && revision === dialogRevision) {
                joinError.textContent = error.message || "Could not join the server.";
                joinError.hidden = false;
            }
        } finally {
            joinSubmit.disabled = false;
        }
    });

    nameField.addEventListener("input", () => { if (draft) renderDraftIcon(); });
    channelChoice.forEach((input) => input.addEventListener("change", updateCustomChannel));
    back.addEventListener("click", () => { if (draft && !draft.submitting) showStep(draft.step - 1); });
    cancel.addEventListener("click", cancelDraft);
    removeIcon.addEventListener("click", () => {
        if (!draft) return;
        draft.icon = "";
        draft.iconRevision += 1;
        iconField.value = "";
        removeIcon.hidden = true;
        next.disabled = false;
        showSetupError("");
        renderDraftIcon();
        iconField.focus();
    });
    iconField.addEventListener("change", async () => {
        const file = iconField.files[0];
        if (!file || !draft) return;
        const current = draft;
        const revision = ++current.iconRevision;
        const isCurrent = () => draft === current && current.iconRevision === revision;
        next.disabled = true;
        showSetupError("");
        let image;
        try {
            if (file.size > 8 * 1024 * 1024) throw new Error("Choose an image under 8 MB.");
            image = await createImageBitmap(file);
            if (!isCurrent()) return;
            const edge = Math.min(image.width, image.height);
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 192;
            canvas.getContext("2d").drawImage(image, (image.width - edge) / 2, (image.height - edge) / 2, edge, edge, 0, 0, 192, 192);
            current.icon = canvas.toDataURL("image/png");
            removeIcon.hidden = false;
            renderDraftIcon();
        } catch (error) {
            if (isCurrent()) showSetupError(file.size > 8 * 1024 * 1024 ? error.message : "Choose a readable image file.");
        } finally {
            image?.close();
            if (isCurrent()) next.disabled = false;
        }
    });

    setupForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!draft || next.disabled) return;
        const name = nameField.value.trim();
        if (!name) {
            showSetupError("Enter a server name.");
            nameField.focus();
            return;
        }
        if (draft.step < steps.length - 1) {
            showStep(draft.step + 1);
            return;
        }
        const channel = channelChoice.value === "custom"
            ? channelField.value.trim().toLowerCase().replace(/\s+/g, "-") : "general";
        if (!/^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(channel)) {
            showSetupError("Use letters, numbers, spaces or hyphens in the channel name.");
            channelField.focus();
            return;
        }
        const current = draft;
        current.submitting = true;
        cancel.disabled = back.disabled = next.disabled = true;
        next.textContent = "Creating…";
        showSetupError("");
        try {
            const result = await api.createServer({ name, channel_name: channel, icon: current.icon, creation_key: current.key });
            storeServer(result.server);
            if (draft === current) showServer(result.server);
        } catch (error) {
            if (draft === current) showSetupError(error.message || "Could not create the server.");
        } finally {
            if (draft !== current) return;
            current.submitting = false;
            cancel.disabled = back.disabled = next.disabled = false;
            next.textContent = "Create server";
        }
    });

    moreMembers.addEventListener("click", () => void loadMembers(memberCursor ?? 0));
    workspace.querySelector("[data-server-copy]").addEventListener("click", async () => {
        try {
            await navigator.clipboard.writeText(inviteCode.value);
            copyStatus.textContent = "Invite code copied.";
        } catch {
            inviteCode.select();
            copyStatus.textContent = "Invite code selected. Press Ctrl+C to copy it.";
        }
        copyStatus.hidden = false;
    });

    window.addEventListener("omexi:view-changed", (event) => {
        if (event.detail.view === "server") return;
        lastView = event.detail.view;
        if (!draft && !selectedServer) return;
        resetDraft();
        selectedServer = null;
        memberRevision += 1;
        renderRails();
    });
    window.addEventListener("online", refreshServers);
    void refreshServers();
})();
