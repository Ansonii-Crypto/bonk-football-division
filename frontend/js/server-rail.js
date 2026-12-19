(() => {
    "use strict";

    const workspace = document.getElementById("server-workspace");
    const api = window.omexiApi;
    if (!window.omexiInvites || !workspace || !api) return;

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
    const overviewLink = workspace.querySelector("[data-server-overview-open]");
    const rulesLink = workspace.querySelector("[data-server-rules-open]");
    const notices = window.omexiServerNotices.mount(workspace.querySelector("[data-server-notices]"), (serverId, rights) => {
        window.dispatchEvent(new CustomEvent("omexi:server-restriction", {
            detail: { serverId, permissions: notices.apply(rights) }
        }));
    });
    const settings = workspace.querySelector("[data-server-settings]");
    const createButtons = workspace.querySelectorAll("[data-server-channel-create]");
    const createDialog = document.getElementById("server-create-channel-dialog");
    const createForm = createDialog.querySelector("form");
    const createCancel = createForm.querySelector("[data-server-channel-cancel]");
    const createSubmit = createForm.querySelector('[type="submit"]');
    const createError = createForm.querySelector("[data-server-channel-error]");
    const overview = window.omexiServerOverview.mount({ workspace, paintIcon });
    const members = workspace.querySelector("[data-server-member-pane]");
    const workspaceGrid = members.closest(".server-workspace-grid");
    const compact = window.matchMedia("(max-width: 720px)");
    let desktopMembersCollapsed = false;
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
    const serverMenu = window.omexiContextMenu.create("server-actions", [
        { "open-server": "Open server", "open-channel": "Open channel", invite: "Invite people", "server-settings": "Server settings",
            "server-rules": "Server rules", moderation: "Moderation" },
        { "copy-server-id": "Copy server ID", "copy-channel-name": "Copy channel name", "copy-channel-id": "Copy channel ID" },
        { "delete-channel": "Delete channel", "leave-server": "Leave server", "delete-server": "Delete server" }
    ]);
    const deleteDialog = document.getElementById("server-delete-dialog");
    const deleteForm = deleteDialog.querySelector("form");
    const deleteCancel = deleteForm.querySelector('[type="button"]');
    const deleteSubmit = deleteForm.querySelector('[type="submit"]');
    const deleteError = deleteForm.querySelector("[data-server-delete-error]");
    const steps = ["name", "icon", "channel"];

    let servers = new Map();
    let selectedServer = null;
    const permits = (key) => Boolean(selectedServer?.is_owner || selectedServer?.permissions?.[key]);
    const memberActions = ["ban_members", "kick_members", "timeout_members", "warn_members"];
    const staff = server => server?.is_owner || [...memberActions, "view_mod_log"].some(key => server?.permissions?.[key]);
    function syncRulesLink() {
        rulesLink.hidden = !selectedServer;
        settings.hidden = !staff(selectedServer);
        settings.title = selectedServer?.is_owner ? "Server settings" : "Server moderation";
        settings.setAttribute("aria-label", settings.title);
    }

    window.omexiServerActions = {
        permissions: rights => notices.apply(rights),
        forMember(userId, trigger) {
            if (!selectedServer || !trigger?.closest("#server-workspace") || !memberActions.some(permits)) return false;
            const id = Number(userId);
            if (!Number.isSafeInteger(id) || id < 1) return false;
            const row = memberList.querySelector(`.server-member[data-profile-id="${id}"]`);
            if (row && Number(row.dataset.priority) >= (selectedServer.is_owner ? 256 : notices.priority)) return false;
            const server = selectedServer;
            return () => {
                if (selectedServer?.id === server.id) overview.openSettings("members", trigger, id);
            };
        }
    };
    let draft = null;
    let lastView = "home";
    let listRevision = 0;
    let memberRevision = 0;
    let channelRevision = 0;
    let channels = [];
    let selectedChannel = null;
    let selectedInfo = null;
    let channelsCollapsed = false;
    let memberCursor = null;
    let selectedMember = null;
    let memberMediaRequest = null;
    let deleteTarget;
    let inviteChannelId;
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

    function openServerActions(event) {
        const trigger = event.target.closest("[data-server-id]");
        const server = servers.get(trigger?.dataset.serverId);
        if (!server) return;
        event.preventDefault();
        if (removingServers.has(String(server.id))) return;
        serverMenu.open({
            label: "Server actions", anchor: trigger,
            actions: {
                "open-server": server.id !== selectedServer?.id && (() => showServer(server)),
                "server-settings": server.is_owner && (() => {
                    if (server.id !== selectedServer?.id) showServer(server);
                    void overview.openSettings();
                }),
                "server-rules": () => {
                    if (server.id !== selectedServer?.id) showServer(server);
                    selectChannel(null, "rules");
                },
                moderation: staff(server) && (() => {
                    if (server.id !== selectedServer?.id) showServer(server);
                    overview.openSettings(memberActions.some(permits) ? "members" : "log", trigger);
                }),
                "copy-server-id": () => window.omexiContextMenu.copy(server.id),
                [server.is_owner ? "delete-server" : "leave-server"]: () => leaveOrDeleteServer(server, trigger)
            }
        });
    }

    function openChannelActions(event) {
        const row = event.target.closest(".server-channel-row");
        const button = row?.querySelector("[data-server-channel]");
        const trigger = event.target.closest("[data-server-channel-actions]") || button;
        const channel = channels.find((entry) => String(entry.id) === button?.dataset.serverChannel);
        if (!channel || !selectedServer) return;
        event.preventDefault();
        serverMenu.open({
            label: "Channel actions", anchor: row, trigger,
            actions: {
                "open-channel": channel.id !== selectedChannel?.id && (() => selectChannel(channel)),
                invite: permits("invite") && (() => openChannelInvite(channel)),
                "copy-channel-name": () => window.omexiContextMenu.copy(channel.name),
                "copy-channel-id": () => window.omexiContextMenu.copy(channel.id),
                "delete-channel": permits("delete_channels") && (() => confirmDelete(selectedServer, trigger, channel))
            }
        });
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

    function selectChannel(channel, info = "overview") {
        const previousInfo = selectedInfo;
        selectedInfo = selectedServer && !channel ? info : null;
        const heading = channel ? "#" + channel.name : selectedInfo === "rules" ? "Server rules" : "Server overview";
        channelHeading.textContent = heading;
        channelHeading.title = heading;
        overviewLink.hidden = !selectedServer;
        syncRulesLink();
        for (const [name, button] of [["overview", overviewLink], ["rules", rulesLink]]) {
            if (name === selectedInfo) button.setAttribute("aria-current", "page");
            else button.removeAttribute("aria-current");
        }
        for (const button of createButtons) button.hidden = !permits("create_channels");
        overview.sync(selectedServer, selectedInfo, channels.length);
        if (previousInfo !== selectedInfo || selectedChannel?.channel_id !== channel?.channel_id) closeMemberProfile();
        if (selectedChannel?.channel_id === channel?.channel_id) return;
        selectedChannel = channel;
        for (const button of channelList.querySelectorAll("[data-server-channel]")) {
            if (button.dataset.serverChannel === String(channel?.id)) button.setAttribute("aria-current", "page");
            else button.removeAttribute("aria-current");
        }
        window.dispatchEvent(new CustomEvent("omexi:server-chat", {
            detail: channel ? { ...channel, serverId: selectedServer.id, permissions: notices.apply(selectedServer.permissions) } : null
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
        const activeChannel = preferredChannel
            ? channels.find((channel) => channel.channel_id === preferredChannel.channel_id) || channels[0] || null
            : null;
        // The server list only carries its first channel. Never reopen a stale one.
        if (selectedServer) {
            selectedServer.channel = channels[0] ?? null;
            const stored = servers.get(String(selectedServer.id));
            if (stored) stored.channel = selectedServer.channel;
        }
        const focusedId = channelList.contains(document.activeElement)
            ? document.activeElement.closest(".server-channel-row")?.querySelector("[data-server-channel]")?.dataset.serverChannel : null;
        channelList.replaceChildren(...channels.map((channel) => {
            const row = document.createElement("div");
            row.className = "server-channel-row";
            const button = document.createElement("button");
            button.type = "button";
            button.className = "server-channel";
            button.dataset.serverChannel = channel.id;
            button.title = "#" + channel.name;
            button.setAttribute("aria-keyshortcuts", "Shift+F10");
            if (channel === activeChannel) button.setAttribute("aria-current", "page");
            const marker = document.createElement("span");
            marker.setAttribute("aria-hidden", "true");
            marker.textContent = "#";
            const name = document.createElement("span");
            name.dataset.serverChannelName = "";
            name.textContent = channel.name;
            button.append(marker, name);
            row.append(button);
            if (permits("invite")) {
                const invite = channelInviteButton.content.firstElementChild.cloneNode(true);
                invite.dataset.serverInviteOpen = channel.id;
                invite.title = "Invite to #" + channel.name;
                invite.setAttribute("aria-label", invite.title);
                row.append(invite);
            }
            const actions = document.createElement("button");
            actions.type = "button";
            actions.className = "server-channel-tool";
            actions.dataset.serverChannelActions = "";
            actions.title = "Options for #" + channel.name;
            actions.setAttribute("aria-label", actions.title);
            actions.setAttribute("aria-haspopup", "menu");
            actions.textContent = "⋯";
            row.append(actions);
            return row;
        }));
        // The channel list can change under a reader, including on reconnect.
        selectChannel(activeChannel, selectedInfo || "overview");
        if (focusedId) (channelList.querySelector('[data-server-channel="' + focusedId + '"]') || channelHeading).focus({ preventScroll: true });
    }

    async function loadChannels(serverId) {
        const revision = ++channelRevision;
        try {
            const result = await api.getServerChannels(serverId);
            if (revision !== channelRevision || selectedServer?.id !== serverId) return;
            const changed = result.permissions && JSON.stringify(result.permissions) !== JSON.stringify(selectedServer.permissions);
            if (changed) selectedServer.permissions = result.permissions;
            if (!changed && channels.length === result.channels.length &&
                channels.every((channel, index) => channel.channel_id === result.channels[index].channel_id)) return;
            showChannels(result.channels);
        } catch {
            // The first channel from the server list remains available.
        }
    }

    function openChannelInvite(channel) {
        if (!permits("invite")) return;
        const serverId = selectedServer.id;
        inviteChannelId = channel.id;
        return window.omexiInvites.share("#" + channel.name, async () => {
            const result = await api.getServerChannelInvite(serverId, channel.id);
            return result.invite_code;
        });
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
        notices.select(null);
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
        const row = document.createElement("div");
        row.className = "server-member groups-member";
        row.classList.toggle("is-offline", !member.is_online);
        row.dataset.omexiPerson = "";
        row.dataset.profileId = member.id;
        row.dataset.priority = member.priority;
        row.dataset.profileUsername = member.username;
        row.dataset.profileName = member.display_name || member.username;
        row.dataset.profileDiscriminator = member.discriminator || "0000";
        row.dataset.profileStatus = member.status_text || (member.is_online ? "Online" : "Offline");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "groups-member-open";
        button.setAttribute("aria-controls", memberProfile.id);
        button.setAttribute("aria-expanded", "false");
        const avatar = document.createElement("span");
        avatar.className = "dm-user-avatar-mini groups-member-avatar server-member-avatar";
        avatar.setAttribute("aria-hidden", "true");
        const body = document.createElement("span");
        body.className = "groups-member-body";
        const name = document.createElement("span");
        name.className = "groups-member-name";
        name.textContent = `${row.dataset.profileName}#${row.dataset.profileDiscriminator}`;
        memberSurfaces.set(row, member.profile_surfaces);
        window.omexiProfileSurfaces.paint(row, "member_row", member.profile_surfaces, { userId: member.id });
        const status = document.createElement("span");
        status.className = "groups-member-status";
        status.textContent = row.dataset.profileStatus;
        status.title = status.textContent;
        body.append(name, status);
        button.append(avatar, body);
        row.append(button);
        window.omexiRoles.paintMember(row, member.display_role);
        item.append(row);
        if (member.media?.avatar) {
            memberAvatars.set(row, member.media.avatar);
            memberAvatarObserver.observe(row);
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
        const opener = trigger.querySelector(".groups-member-open");
        opener.setAttribute("aria-expanded", "false");
        memberProfile.hidden = true;
        window.omexiMemberProfilePosition.detach(memberProfile);
        paintMemberProfile(null);
        window.omexiProfileSurfaces.paint(memberProfile, null);
        if (restoreFocus && opener.isConnected) opener.focus({ preventScroll: true });
    }

    function openMemberProfile(trigger) {
        if (members.inert || members.hidden) return;
        const alreadyOpen = selectedMember === trigger;
        closeMemberProfile(alreadyOpen);
        if (alreadyOpen) return;

        const { profileId, profileName, profileUsername, profileDiscriminator, profileStatus } = trigger.dataset;
        selectedMember = trigger;
        trigger.querySelector(".groups-member-open").setAttribute("aria-expanded", "true");
        memberProfile.querySelector("[data-server-member-profile-name]").textContent = profileName;
        memberProfile.querySelector("[data-server-member-profile-handle]").textContent = `${profileUsername}#${profileDiscriminator}`;
        const status = memberProfile.querySelector("[data-server-member-profile-status]");
        status.textContent = profileStatus;
        status.hidden = !profileStatus;
        window.omexiProfileSurfaces.paint(memberProfile, "compact_profile", memberSurfaces.get(trigger), { userId: profileId });
        memberProfile.hidden = false;
        window.omexiMemberProfilePosition.attach(memberProfile, trigger,
            details.querySelector(".dm-thread, .server-overview:not([hidden])"));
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
            window.omexiProfileSurfaces.paint(trigger, "member_row", profile_surfaces, { userId: profileId });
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

    // Look up only the pages already in view. Keep the avatar elements, profile
    // anchor and list position intact while a bulk edit changes the badges.
    let pendingBadges;
    async function refreshBadges(serverId) {
        const rows = new Map(Array.from(memberList.querySelectorAll(".server-member"),
            row => [Number(row.dataset.profileId), row]));
        pendingBadges = rows;
        let after = 0;
        try {
            while (rows.size && after !== null) {
                const page = await api.getServerMembers(serverId, after);
                if (pendingBadges !== rows) return;
                for (const member of page.members) {
                    const row = rows.get(member.id);
                    if (row) {
                        row.dataset.priority = member.priority;
                        window.omexiRoles.paintMember(row, member.display_role);
                    }
                    rows.delete(member.id);
                }
                after = page.next_cursor;
                // A member who left in the meantime won't appear in any later page.
                if (after !== null) for (const key of rows.keys()) if (key <= after) rows.delete(key);
            }
        } catch {
            // A normal roster load will pick up the current badges on reconnect.
        } finally {
            if (pendingBadges === rows) pendingBadges = null;
        }
    }

    function clearMembers() {
        pendingBadges = null;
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
        notices.select(server.id);
        workspace.querySelector("[data-server-role]").textContent = server.is_owner ? "Owner" : "Member";
        title.textContent = server.name;
        paintIcon(workspace.querySelector("[data-server-workspace-icon]"), server.name, server.icon_url);
        details.hidden = false;
        closeMemberProfile();
        setMemberPaneVisible(true);
        setChannelPaneAvailable(true);
        clearMembers();
        enterWorkspace();
        if (previousServerId !== server.id) selectedInfo = null;
        if (previousServerId !== server.id || invitedChannel) {
            let entries = previousServerId === server.id ? channels : [server.channel];
            if (invitedChannel && !entries.some((channel) => channel?.id === invitedChannel.id)) {
                entries = [...entries, invitedChannel];
            }
            showChannels(entries, invitedChannel ?? server.channel);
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

    function openDialog(trigger) {
        window.omexiInvites.open({
            kind: "server",
            create: () => beginDraft(trigger),
            join: async (code) => {
                const result = await api.joinServer(code);
                storeServer(result.server);
                return result;
            },
            enter: (result) => showServer(result.server, result.channel)
        });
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
        window.omexiContextMenu.bind(rail, openServerActions);
    }
    window.omexiContextMenu.bind(channelList, openChannelActions);

    function confirmDelete(server, trigger, channel = null) {
        deleteTarget = { server, trigger, channel };
        deleteDialog.querySelector("#server-delete-title").textContent = channel ? "Delete channel?" : "Delete server?";
        deleteDialog.querySelector("#server-delete-description").textContent = channel
            ? "#" + channel.name + " and all its messages will be permanently deleted. Its invite code will expire."
            : server.name + " and its channel history will be permanently deleted. Its invite codes will expire.";
        deleteSubmit.textContent = channel ? "Delete channel" : "Delete server";
        deleteError.hidden = true;
        deleteDialog.showModal();
    }

    async function leaveOrDeleteServer(server, trigger) {
        if (server.is_owner) return confirmDelete(server, trigger);
        try {
            await removeServer(server);
        } catch (error) {
            window.dispatchEvent(new CustomEvent("omexi:toast", { detail: {
                message: error.message || "Could not leave the server.", variant: "error"
            } }));
        }
    }
    deleteCancel.addEventListener("click", () => deleteDialog.close());
    deleteDialog.addEventListener("cancel", (event) => {
        if (deleteSubmit.disabled) event.preventDefault();
    });
    deleteDialog.addEventListener("close", () => {
        if (deleteTarget?.channel) {
            if (selectedServer?.id === deleteTarget.server.id) {
                (deleteTarget.trigger.isConnected ? deleteTarget.trigger : channelHeading).focus({ preventScroll: true });
            }
        } else focusServerRail(deleteTarget?.trigger);
        deleteTarget = null;
    });
    deleteForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!deleteTarget || deleteSubmit.disabled) return;
        deleteCancel.disabled = deleteSubmit.disabled = true;
        deleteError.hidden = true;
        try {
            const { server, channel } = deleteTarget;
            if (channel) {
                await api.deleteServerChannel(server.id, channel.id);
                channelsChanged({ serverId: server.id, deletedChannelId: channel.id });
            } else {
                await removeServer(server);
            }
            deleteDialog.close();
        } catch (error) {
            deleteError.textContent = error.message || "Could not complete the deletion.";
            deleteError.hidden = false;
        } finally {
            deleteCancel.disabled = deleteSubmit.disabled = false;
        }
    });

    function channelsChanged({ serverId, deletedChannelId }) {
        if (serverId !== selectedServer?.id) {
            void refreshServers();
            return;
        }
        if (deletedChannelId) {
            if (inviteDialog.open && inviteChannelId === deletedChannelId) inviteDialog.close();
            if (deleteTarget?.channel?.id === deletedChannelId && !deleteSubmit.disabled) deleteDialog.close();
            const index = channels.findIndex((channel) => channel.id === deletedChannelId);
            if (index !== -1) {
                const remaining = channels.filter((channel) => channel.id !== deletedChannelId);
                const next = selectedChannel?.id === deletedChannelId ? remaining[index] ?? remaining.at(-1) : selectedChannel;
                showChannels(remaining, next);
            }
        }
        void loadChannels(serverId);
    }

    function normalizeChannelName(value) {
        const name = value.trim().toLowerCase().replace(/\s+/g, "-");
        return /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(name) ? name : "";
    }

    const invalidChannelName = "Use letters, numbers, spaces or hyphens in the channel name.";
    for (const button of createButtons) {
        button.addEventListener("click", () => {
            if (!permits("create_channels") || createDialog.open) return;
            createForm.reset();
            createError.hidden = true;
            createDialog.showModal();
        });
    }
    createCancel.addEventListener("click", () => createDialog.close());
    createDialog.addEventListener("cancel", (event) => {
        if (createSubmit.disabled) event.preventDefault();
    });
    createForm.elements.channel.addEventListener("input", () => { createError.hidden = true; });
    createForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!permits("create_channels") || createSubmit.disabled) return;
        const serverId = selectedServer.id;
        const input = createForm.elements.channel;
        const name = normalizeChannelName(input.value);
        if (!name) {
            createError.textContent = invalidChannelName;
            createError.hidden = false;
            input.focus();
            return;
        }
        createError.hidden = true;
        createCancel.disabled = createSubmit.disabled = input.disabled = true;
        try {
            const { channel } = await api.createServerChannel(serverId, name);
            if (selectedServer?.id !== serverId) return;
            createDialog.close();
            // A socket event can arrive before the HTTP response.
            const entries = channels.some((item) => item.id === channel.id) ? channels : [...channels, channel];
            showChannels(entries, channel);
            channelHeading.focus({ preventScroll: true });
            void loadChannels(serverId);
        } catch (error) {
            createError.textContent = error.message || "Could not create the channel.";
            createError.hidden = false;
        } finally {
            createCancel.disabled = createSubmit.disabled = input.disabled = false;
            if (createDialog.open) input.focus();
        }
    });
    overviewLink.addEventListener("click", () => selectChannel(null));
    rulesLink.addEventListener("click", () => selectChannel(null, "rules"));
    window.addEventListener("omexi:server-moderation-changed", ({ detail }) => {
        if (detail.serverId !== selectedServer?.id) return;
        if (detail.personal) void notices.refresh();
        if (detail.rules && selectedInfo === "rules") void overview.refresh();
        if (detail.roster) {
            closeMemberProfile();
            clearMembers();
            void loadMembers();
            if (selectedInfo === "overview") void overview.refresh();
        }
        overview.refreshModeration(detail.serverId);
    });
    inviteDialog.addEventListener("close", () => { inviteChannelId = null; });
    window.addEventListener("omexi:server-channels-changed", (event) => channelsChanged(event.detail));
    window.addEventListener("omexi:roles-changed", ({ detail }) => {
        const { scope, id, permissions, refreshMembers, memberId, display_role } = detail;
        if (scope !== "servers") return;
        const previous = selectedServer?.permissions;
        const server = servers.get(String(id));
        if (server) server.permissions = permissions;
        if (selectedServer?.id !== id) return;
        selectedServer.permissions = permissions;
        syncRulesLink();
        void notices.refresh();
        overview.refreshModeration(id);
        if (refreshMembers && memberId) {
            pendingBadges?.delete(memberId);
            const row = memberList.querySelector(`.server-member[data-profile-id="${CSS.escape(String(memberId))}"]`);
            window.omexiRoles.paintMember(row, display_role);
        } else if (refreshMembers) {
            void refreshBadges(id);
        }
        if (["invite", "create_channels", "delete_channels"].every(key => previous?.[key] === permissions[key])) return;
        if (!permits("invite") && inviteChannelId) inviteDialog.close();
        if (!permits("create_channels") && createDialog.open) createDialog.close();
        if (!permits("delete_channels") && deleteTarget?.channel) deleteDialog.close();
        showChannels(channels);
    });
    window.addEventListener("omexi:socket-open", () => {
        if (selectedServer) void loadChannels(selectedServer.id);
        if (selectedServer) overview.refreshModeration(selectedServer.id);
        void notices.refresh();
        void overview.refresh();
        void refreshServers();
    });
    nameField.addEventListener("input", () => { if (draft) renderDraftIcon(); });
    channelChoice.forEach((input) => input.addEventListener("change", updateCustomChannel));
    back.addEventListener("click", () => { if (draft && !draft.submitting) showStep(draft.step - 1); });
    cancel.addEventListener("click", cancelDraft);
    removeIcon.addEventListener("click", () => {
        if (!draft) return;
        draft.icon = "";
        draft.iconRevision += 1;
        removeIcon.hidden = true;
        next.disabled = false;
        showSetupError("");
        renderDraftIcon();
        iconField.focus();
    });
    iconField.addEventListener("click", async () => {
        if (!draft) return;
        const current = draft;
        const revision = ++current.iconRevision;
        const isCurrent = () => draft === current && current.iconRevision === revision;
        next.disabled = true;
        showSetupError("");
        try {
            const picked = await window.omexiProfileCrop.open({
                mode: "server", kind: "icon", url: current.icon, trigger: iconField
            });
            if (!isCurrent() || !picked) return;
            current.icon = picked.url;
            removeIcon.hidden = false;
            renderDraftIcon();
        } catch (error) {
            if (isCurrent()) showSetupError(error.message);
        } finally {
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
        const channel = channelChoice.value === "custom" ? normalizeChannelName(channelField.value) : "general";
        if (!channel) {
            showSetupError(invalidChannelName);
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
        if (event.target.closest("[data-server-channel-actions]")) return openChannelActions(event);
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
    workspaceGrid.classList.toggle("is-members-collapsed", compact.matches);
    compact.addEventListener("change", () => {
        workspaceGrid.classList.toggle("is-members-collapsed", compact.matches || desktopMembersCollapsed);
        if (selectedServer) setMemberPaneVisible(true);
    });
    memberToggle.addEventListener("click", () => {
        const collapsed = workspaceGrid.classList.toggle("is-members-collapsed");
        if (!compact.matches) desktopMembersCollapsed = collapsed;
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
    window.addEventListener("omexi:view-changed", (event) => {
        serverMenu.close();
        if (event.detail.view === "server") return;
        lastView = event.detail.view;
        if (!draft && !selectedServer) return;
        if (createDialog.open) createDialog.close();
        if (deleteTarget?.channel && deleteDialog.open) deleteDialog.close();
        notices.select(null);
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
    window.addEventListener("omexi:server-membership-changed", ({ detail }) => {
        const server = detail && servers.get(String(detail.serverId));
        if (server && (detail.action === "kick" || detail.action === "ban")) {
            servers.delete(String(detail.serverId));
            updateServerList();
            window.dispatchEvent(new CustomEvent("omexi:removed-from-server", {
                detail: { name: server.name, action: detail.action }
            }));
        }
        void refreshServers();
    });
    window.addEventListener("online", refreshServers);
    void refreshServers();
})();
