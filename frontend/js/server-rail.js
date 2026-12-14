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
    const channelPane = workspace.querySelector("[data-server-channel-pane]");
    const channelToggle = workspace.querySelector("[data-server-channel-toggle]");
    const channelList = workspace.querySelector("[data-server-channel-list]");
    const noChannels = workspace.querySelector("[data-server-no-channels]");
    const channelHeading = workspace.querySelector("[data-server-space-channel]");
    const channelInviteButton = document.getElementById("server-channel-invite-button");
    const inviteDialog = document.getElementById("server-invite-dialog");
    const inviteTitle = document.getElementById("server-invite-title");
    const inviteCode = document.getElementById("server-invite-code");
    const copyInvite = inviteDialog.querySelector("[data-server-copy]");
    const copyStatus = inviteDialog.querySelector("[data-server-copy-status]");
    const members = workspace.querySelector("[data-server-member-pane]");
    const workspaceGrid = members.closest(".server-workspace-grid");
    const memberToggle = workspace.querySelector("[data-server-member-toggle]");
    const memberList = members.querySelector("[data-server-member-list]");
    const onlineMembers = memberList.querySelector("[data-server-members-online]");
    const offlineMembers = memberList.querySelector("[data-server-members-offline]");
    const memberCount = members.querySelector("[data-server-member-count]");
    const memberStatus = members.querySelector("[data-server-member-status]");
    const moreMembers = members.querySelector("[data-server-more-members]");
    const memberProfile = members.querySelector("[data-server-member-profile]");
    const memberProfileExpand = memberProfile.querySelector("[data-server-member-profile-expand]");
    const memberAvatars = new WeakMap();
    const memberSurfaces = new WeakMap();
    const hoveredMemberRows = new WeakSet();
    const memberAvatarObserver = new IntersectionObserver((entries, observer) => {
        for (const { target, isIntersecting } of entries) {
            if (!isIntersecting) continue;
            observer.unobserve(target);
            if (target.isConnected) paintMemberAvatar(target);
        }
    }, { root: memberList, rootMargin: "80px 0px" });
    const joinForm = dialog.querySelector('[data-server-panel="join"]');
    const joinError = joinForm.querySelector("[data-server-error]");
    const joinSubmit = joinForm.querySelector('button[type="submit"]');
    const actions = document.getElementById("server-actions");
    const membershipAction = actions.querySelector("button");
    const deleteDialog = document.getElementById("server-delete-dialog");
    const deleteForm = deleteDialog.querySelector("form");
    const deleteCancel = deleteForm.querySelector('[type="button"]');
    const deleteSubmit = deleteForm.querySelector('[type="submit"]');
    const deleteError = deleteForm.querySelector("[data-server-delete-error]");
    const steps = ["name", "icon", "channel"];

    let servers = new Map();
    let selectedServer = null;
    let draft = null;
    let lastView = "home";
    let listRevision = 0;
    let memberRevision = 0;
    let channelRevision = 0;
    let channels = [];
    let selectedChannel = null;
    let channelsCollapsed = false;
    let memberCursor = null;
    let selectedMember = null;
    let memberMediaRequest = null;
    let dialogRevision = 0;
    let inviteRevision = 0;
    let dialogTrigger;
    let actionTarget;
    let deleteTarget;
    const removingServers = new Set();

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
                button.setAttribute("aria-keyshortcuts", "Shift+F10");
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
            if (activeId) (nextFocus || rail.parentElement.querySelector('[data-server-open="choose"]'))?.focus();
        }
        if (draft) renderDraftIcon();
    }

    function updateServerList() {
        if (actionTarget && !servers.has(String(actionTarget.server.id))) closeServerActions();
        if (selectedServer && !servers.has(String(selectedServer.id))) {
            navigate(lastView);
            focusServerRail();
        }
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

    function focusServerRail(trigger) {
        const fallback = document.querySelector('.view.is-active [data-server-open="choose"]');
        const target = trigger?.isConnected && trigger.closest(".view.is-active") ? trigger : fallback;
        target?.focus({ preventScroll: true });
    }

    function closeServerActions() {
        const target = actionTarget;
        actionTarget = null;
        actions.classList.remove("is-open");
        actions.setAttribute("aria-hidden", "true");
        return target;
    }

    function openServerActions(event) {
        const trigger = event.target.closest("[data-server-id]");
        const server = servers.get(trigger?.dataset.serverId);
        if (!server) return;
        event.preventDefault();
        if (removingServers.has(String(server.id))) return;
        actionTarget = { server, trigger };
        membershipAction.textContent = server.is_owner ? "Delete server" : "Leave server";
        actions.classList.add("is-open");
        const bounds = trigger.getBoundingClientRect();
        const { width, height } = actions.getBoundingClientRect();
        const atPointer = event.clientX || event.clientY;
        const x = atPointer ? event.clientX : bounds.right;
        const y = atPointer ? event.clientY : bounds.bottom;
        const left = Math.max(8, Math.min(x, window.innerWidth - width - 8));
        const top = Math.max(8, Math.min(y, window.innerHeight - height - 8));
        actions.style.setProperty("--dm-message-action-panel-left", left + "px");
        actions.style.setProperty("--dm-message-action-panel-top", top + "px");
        actions.setAttribute("aria-hidden", "false");
        membershipAction.focus({ preventScroll: true });
    }

    async function removeServer(server) {
        const id = String(server.id);
        removingServers.add(id);
        try {
            if (server.is_owner) await api.deleteServer(id);
            else await api.leaveServer(id);
        } catch (error) {
            if (error.status !== 404) throw error;
        } finally {
            removingServers.delete(id);
        }
        servers.delete(id);
        void refreshServers();
        updateServerList();
    }

    function enterWorkspace() {
        const activeView = document.querySelector(".view.is-active")?.dataset.view;
        if (activeView && activeView !== "server") lastView = activeView;
        navigate("server");
    }

    function selectChannel(channel) {
        const heading = channel ? "#" + channel.name : "Text channels";
        channelHeading.textContent = heading;
        channelHeading.title = heading;
        if (selectedChannel?.channel_id === channel?.channel_id) return;
        selectedChannel = channel;
        for (const button of channelList.querySelectorAll("[data-server-channel]")) {
            if (button.dataset.serverChannel === String(channel?.id)) button.setAttribute("aria-current", "page");
            else button.removeAttribute("aria-current");
        }
        window.dispatchEvent(new CustomEvent("omexi:server-chat", {
            detail: channel ? { ...channel, serverId: selectedServer.id } : null
        }));
    }

    function setChannelPaneAvailable(available) {
        const collapsed = available && channelsCollapsed;
        workspaceGrid.classList.toggle("is-channels-collapsed", collapsed);
        channelPane.inert = collapsed;
        channelToggle.hidden = !available;
        channelToggle.setAttribute("aria-expanded", String(!collapsed));
        const label = collapsed ? "Show channel list" : "Hide channel list";
        channelToggle.setAttribute("aria-label", label);
        channelToggle.title = label;
    }

    function showChannels(entries, preferredChannel = selectedChannel) {
        channels = entries.filter((channel) => Number.isSafeInteger(channel?.channel_id));
        noChannels.hidden = channels.length > 0;
        const activeChannel = channels.find((channel) => channel.channel_id === preferredChannel?.channel_id) || channels[0] || null;
        channelList.replaceChildren(...channels.map((channel) => {
            const row = document.createElement("div");
            row.className = "server-channel-row";
            const button = document.createElement("button");
            button.type = "button";
            button.className = "server-channel";
            button.dataset.serverChannel = channel.id;
            if (channel === activeChannel) button.setAttribute("aria-current", "page");
            const marker = document.createElement("span");
            marker.setAttribute("aria-hidden", "true");
            marker.textContent = "#";
            const name = document.createElement("span");
            name.dataset.serverChannelName = "";
            name.textContent = channel.name;
            button.append(marker, name);
            row.append(button);
            if (selectedServer?.is_owner) {
                const invite = channelInviteButton.content.firstElementChild.cloneNode(true);
                invite.dataset.serverInviteOpen = channel.id;
                invite.title = "Invite to #" + channel.name;
                invite.setAttribute("aria-label", invite.title);
                row.append(invite);
            }
            return row;
        }));
        selectChannel(activeChannel);
    }

    async function loadChannels(serverId) {
        const revision = ++channelRevision;
        try {
            const result = await api.getServerChannels(serverId);
            if (revision !== channelRevision || selectedServer?.id !== serverId) return;
            if (channels.length === result.channels.length &&
                channels.every((channel, index) => channel.channel_id === result.channels[index].channel_id)) return;
            showChannels(result.channels);
        } catch {
            // The first channel from the server list remains available.
        }
    }

    async function openChannelInvite(channel) {
        if (inviteDialog.open || !selectedServer?.is_owner) return;
        const revision = ++inviteRevision;
        inviteTitle.textContent = "Invite to #" + channel.name;
        inviteCode.value = "";
        copyInvite.disabled = true;
        copyStatus.textContent = "Getting invite code…";
        copyStatus.hidden = false;
        inviteDialog.showModal();
        try {
            const result = await api.getServerChannelInvite(selectedServer.id, channel.id);
            if (!inviteDialog.open || revision !== inviteRevision) return;
            inviteCode.value = result.invite_code;
            copyInvite.disabled = false;
            copyStatus.hidden = true;
        } catch (error) {
            if (inviteDialog.open && revision === inviteRevision) {
                copyStatus.textContent = error.message || "Could not get an invite code.";
            }
        }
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
        setMemberPaneVisible(false);
        clearMembers();
        setChannelPaneAvailable(false);
        setupForm.hidden = false;
        cancel.hidden = false;
        removeIcon.hidden = true;
        workspace.querySelector("[data-server-role]").textContent = "Setup";
        channelRevision += 1;
        showChannels([]);
        channelHeading.textContent = channelHeading.title = "Server setup";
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
        button.className = "server-member groups-member";
        button.classList.toggle("is-offline", !member.is_online);
        button.type = "button";
        button.dataset.omexiPerson = "";
        button.dataset.profileId = member.id;
        button.dataset.profileUsername = member.username;
        button.dataset.profileName = member.display_name || member.username;
        button.dataset.profileDiscriminator = member.discriminator || "0000";
        button.dataset.profileStatus = member.status_text || (member.is_online ? "Online" : "Offline");
        button.setAttribute("aria-controls", memberProfile.id);
        button.setAttribute("aria-expanded", "false");
        const avatar = document.createElement("span");
        avatar.className = "dm-user-avatar-mini groups-member-avatar server-member-avatar";
        avatar.setAttribute("aria-hidden", "true");
        const body = document.createElement("span");
        body.className = "groups-member-body";
        const name = document.createElement("span");
        name.className = "groups-member-name";
        name.textContent = `${button.dataset.profileName}#${button.dataset.profileDiscriminator}`;
        memberSurfaces.set(button, member.profile_surfaces);
        window.omexiProfileSurfaces.paint(name, "member_row", member.profile_surfaces, { userId: member.id });
        const status = document.createElement("span");
        status.className = "groups-member-status";
        status.textContent = button.dataset.profileStatus;
        status.title = status.textContent;
        body.append(name, status);
        button.append(avatar, body);
        item.append(button);
        if (member.media?.avatar) {
            memberAvatars.set(button, member.media.avatar);
            memberAvatarObserver.observe(button);
        }
        return item;
    }

    function paintMemberAvatar(row) {
        const still = !hoveredMemberRows.has(row);
        window.omexiProfileMedia.paint(row.querySelector(".server-member-avatar"), memberAvatars.get(row), "avatar", { still });
    }

    function paintMemberProfile(media) {
        const renderer = window.omexiProfileMedia;
        renderer?.paint(memberProfile.querySelector('[data-profile-image="avatar"]'), media?.avatar, "avatar");
        renderer?.paint(memberProfile.querySelector('[data-profile-image="banner"]'), media?.banner, "banner");
    }

    function closeMemberProfile(restoreFocus = false) {
        if (!selectedMember) return;
        const trigger = selectedMember;
        selectedMember = null;
        memberMediaRequest?.abort();
        memberMediaRequest = null;
        trigger.setAttribute("aria-expanded", "false");
        memberProfile.hidden = true;
        window.omexiMemberProfilePosition.detach(memberProfile);
        paintMemberProfile(null);
        window.omexiProfileSurfaces.paint(memberProfile, null);
        if (restoreFocus && trigger.isConnected) trigger.focus({ preventScroll: true });
    }

    function openMemberProfile(trigger) {
        if (members.inert || members.hidden) return;
        const alreadyOpen = selectedMember === trigger;
        closeMemberProfile(alreadyOpen);
        if (alreadyOpen) return;

        const { profileId, profileName, profileUsername, profileDiscriminator, profileStatus } = trigger.dataset;
        selectedMember = trigger;
        trigger.setAttribute("aria-expanded", "true");
        memberProfile.querySelector("[data-server-member-profile-name]").textContent = profileName;
        memberProfile.querySelector("[data-server-member-profile-handle]").textContent = `${profileUsername}#${profileDiscriminator}`;
        const status = memberProfile.querySelector("[data-server-member-profile-status]");
        status.textContent = profileStatus;
        status.hidden = !profileStatus;
        window.omexiProfileSurfaces.paint(memberProfile, "compact_profile", memberSurfaces.get(trigger), { userId: profileId });
        memberProfile.hidden = false;
        window.omexiMemberProfilePosition.attach(memberProfile, trigger, details.querySelector(".dm-thread"));
        memberProfileExpand.focus({ preventScroll: true });

        const request = new AbortController();
        memberMediaRequest = request;
        void api.getUserProfileImages(profileId, null, request.signal).then(({ media, profile_surfaces }) => {
            if (memberMediaRequest !== request) return;
            paintMemberProfile(media);
            memberAvatars.set(trigger, media?.avatar);
            memberSurfaces.set(trigger, profile_surfaces);
            paintMemberAvatar(trigger);
            window.omexiProfileSurfaces.paint(memberProfile, "compact_profile", profile_surfaces, { userId: profileId });
            window.omexiProfileSurfaces.paint(trigger.querySelector(".groups-member-name"), "member_row", profile_surfaces, { userId: profileId });
        }).catch(() => {});
    }

    function setMemberPaneVisible(available) {
        const collapsed = workspaceGrid.classList.contains("is-members-collapsed");
        if (!available || collapsed) closeMemberProfile();
        members.hidden = !available;
        members.inert = !available || collapsed;
        memberToggle.hidden = !available;
        const label = collapsed ? "Show member list" : "Hide member list";
        memberToggle.setAttribute("aria-expanded", String(!collapsed));
        memberToggle.setAttribute("aria-label", label);
        memberToggle.title = label;
    }

    function clearMembers() {
        memberAvatarObserver.disconnect();
        for (const list of [onlineMembers, offlineMembers]) {
            list.replaceChildren();
            list.parentElement.hidden = true;
        }
        memberCount.textContent = "";
        memberCursor = null;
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
            for (const member of result.members) {
                (member.is_online ? onlineMembers : offlineMembers).append(buildMember(member));
            }
            memberCursor = result.next_cursor;
            memberCount.textContent = Number.isInteger(result.member_count) ? result.member_count.toLocaleString() : "";
            for (const list of [onlineMembers, offlineMembers]) {
                const hasMembers = list.childElementCount > 0;
                list.parentElement.hidden = !hasMembers && memberCursor !== null;
                list.hidden = !hasMembers;
                list.nextElementSibling.hidden = hasMembers;
            }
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

    function showServer(server, invitedChannel) {
        const previousServerId = selectedServer?.id;
        resetDraft();
        selectedServer = server;
        workspace.querySelector("[data-server-role]").textContent = server.is_owner ? "Owner" : "Member";
        title.textContent = server.name;
        paintIcon(workspace.querySelector("[data-server-workspace-icon]"), server.name, server.icon_url);
        details.hidden = false;
        closeMemberProfile();
        setMemberPaneVisible(true);
        setChannelPaneAvailable(true);
        clearMembers();
        enterWorkspace();
        if (previousServerId !== server.id || invitedChannel) {
            let entries = previousServerId === server.id ? channels : [server.channel];
            if (invitedChannel && !entries.some((channel) => channel?.id === invitedChannel.id)) {
                entries = [...entries, invitedChannel];
            }
            showChannels(entries, invitedChannel ?? selectedChannel);
        }
        void loadChannels(server.id);
        renderRails();
        channelHeading.focus({ preventScroll: true });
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
        rail.addEventListener("contextmenu", openServerActions);
        rail.addEventListener("keydown", (event) => {
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) openServerActions(event);
        });
    }
    document.addEventListener("pointerdown", (event) => {
        if (actionTarget && !actions.contains(event.target)) closeServerActions();
    });
    actions.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" && event.key !== "Tab") return;
        if (event.key === "Escape") event.preventDefault();
        event.stopPropagation();
        focusServerRail(closeServerActions()?.trigger);
    });
    membershipAction.addEventListener("click", async () => {
        const target = closeServerActions();
        if (!target) return;
        const { server, trigger } = target;
        focusServerRail(trigger);
        if (server.is_owner) {
            deleteTarget = target;
            deleteDialog.querySelector("#server-delete-description").textContent =
                server.name + " and its channel history will be permanently deleted. Its invite codes will expire.";
            deleteError.hidden = true;
            deleteDialog.showModal();
            return;
        }
        try {
            await removeServer(server);
        } catch (error) {
            window.dispatchEvent(new CustomEvent("omexi:toast", { detail: {
                message: error.message || "Could not leave the server.", variant: "error"
            } }));
        }
    });
    deleteCancel.addEventListener("click", () => deleteDialog.close());
    deleteDialog.addEventListener("cancel", (event) => {
        if (deleteSubmit.disabled) event.preventDefault();
    });
    deleteDialog.addEventListener("close", () => {
        focusServerRail(deleteTarget?.trigger);
        deleteTarget = null;
    });
    deleteForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!deleteTarget || deleteSubmit.disabled) return;
        deleteCancel.disabled = deleteSubmit.disabled = true;
        deleteError.hidden = true;
        try {
            await removeServer(deleteTarget.server);
            deleteDialog.close();
        } catch (error) {
            deleteError.textContent = error.message || "Could not delete the server.";
            deleteError.hidden = false;
        } finally {
            deleteCancel.disabled = deleteSubmit.disabled = false;
        }
    });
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
                showServer(result.server, result.channel);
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

    channelList.addEventListener("click", (event) => {
        const button = event.target.closest("[data-server-channel], [data-server-invite-open]");
        if (!button) return;
        const inviteId = button.dataset.serverInviteOpen;
        const channel = channels.find((channel) => String(channel.id) === (inviteId ?? button.dataset.serverChannel));
        if (!channel) return;
        if (inviteId) void openChannelInvite(channel);
        else selectChannel(channel);
    });
    channelToggle.addEventListener("click", () => {
        channelsCollapsed = !channelsCollapsed;
        setChannelPaneAvailable(true);
    });
    moreMembers.addEventListener("click", () => void loadMembers(memberCursor ?? 0));
    memberToggle.addEventListener("click", () => {
        workspaceGrid.classList.toggle("is-members-collapsed");
        setMemberPaneVisible(true);
    });
    memberList.addEventListener("click", (event) => {
        const trigger = event.target instanceof Element && event.target.closest(".server-member");
        if (!trigger) return;
        event.stopPropagation();
        openMemberProfile(trigger);
    });
    for (const type of ["pointerover", "pointerout"]) {
        memberList.addEventListener(type, (event) => {
            if (event.pointerType === "touch" || !(event.target instanceof Element)) return;
            const row = event.target.closest(".server-member");
            if (!row) return;
            if (event.relatedTarget instanceof Node && row.contains(event.relatedTarget)) return;
            if (type === "pointerover") hoveredMemberRows.add(row);
            else hoveredMemberRows.delete(row);
            if (memberAvatars.get(row)?.type === "image/gif") paintMemberAvatar(row);
        });
    }
    memberProfile.querySelector("[data-server-member-profile-close]").addEventListener("click", () => closeMemberProfile(true));
    memberProfile.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        closeMemberProfile(true);
    });
    memberProfileExpand.addEventListener("click", () => {
        if (!selectedMember) return;
        window.dispatchEvent(new CustomEvent("omexi:open-member-profile", { detail: { trigger: selectedMember } }));
    });
    window.addEventListener("omexi:profile-opened", () => closeMemberProfile());
    inviteDialog.querySelector("[data-server-invite-close]").addEventListener("click", () => inviteDialog.close());
    copyInvite.addEventListener("click", async () => {
        const code = inviteCode.value;
        try {
            await navigator.clipboard.writeText(code);
            if (!inviteDialog.open || inviteCode.value !== code) return;
            copyStatus.textContent = "Invite code copied.";
        } catch {
            if (!inviteDialog.open || inviteCode.value !== code) return;
            inviteCode.select();
            copyStatus.textContent = "Invite code selected. Press Ctrl+C to copy it.";
        }
        copyStatus.hidden = false;
    });

    window.addEventListener("omexi:view-changed", (event) => {
        closeServerActions();
        if (event.detail.view === "server") return;
        if (inviteDialog.open) inviteDialog.close();
        lastView = event.detail.view;
        if (!draft && !selectedServer) return;
        resetDraft();
        selectedServer = null;
        memberRevision += 1;
        setMemberPaneVisible(false);
        clearMembers();
        setChannelPaneAvailable(false);
        channelRevision += 1;
        showChannels([]);
        renderRails();
    });
    window.addEventListener("omexi:server-membership-changed", refreshServers);
    window.addEventListener("online", refreshServers);
    void refreshServers();
})();
