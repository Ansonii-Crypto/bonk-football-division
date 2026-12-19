const apiFetch = async (path, options = {}) => {
    const response = await fetch(path, {
        credentials: "include",
        headers: {
            "Content-Type": "application/json",
            ...(options.headers || {})
        },
        ...options
    });

    let data = null;
    try {
        data = await response.json();
    } catch (error) {
        data = null;
    }

    if (!response.ok) {
        const message = data?.error || "Request failed";
        const err = new Error(message);
        err.status = response.status;
        err.data = data;
        throw err;
    }

    return data;
};

const rolePath = (scope, id) => `/api/${encodeURIComponent(scope)}/${encodeURIComponent(id)}/roles`;
const moderationPath = id => `/api/servers/${encodeURIComponent(id)}/moderation`;

const api = {
    getRoles(scope, id, { q, after, role_id } = {}) {
        const query = new URLSearchParams();
        if (q) query.set("q", q);
        if (after) query.set("after", after);
        if (role_id) query.set("role_id", role_id);
        return apiFetch(`${rolePath(scope, id)}?${query}`, { cache: "no-store" });
    },
    createRole: (scope, id, payload) => apiFetch(rolePath(scope, id), {
        method: "POST", body: JSON.stringify(payload)
    }),
    updateRole: (scope, id, roleId, payload) => apiFetch(`${rolePath(scope, id)}/${roleId}`, {
        method: "PATCH", body: JSON.stringify(payload)
    }),
    saveRoles: (scope, id, roles) => apiFetch(rolePath(scope, id), {
        method: "PATCH", body: JSON.stringify({ roles })
    }),
    deleteRole: (scope, id, roleId) => apiFetch(`${rolePath(scope, id)}/${roleId}`, { method: "DELETE" }),
    setRoleMember: (scope, id, roleId, userId, assigned) => apiFetch(
        `${rolePath(scope, id)}/${roleId}/members/${userId}`, { method: "PUT", body: JSON.stringify({ assigned }) }
    ),
    register: (payload) => apiFetch("/api/register", { method: "POST", body: JSON.stringify(payload) }),
    login: (payload) => apiFetch("/api/login", { method: "POST", body: JSON.stringify(payload) }),
    logout: () => apiFetch("/api/logout", { method: "POST" }),
    me: () => apiFetch("/api/me"),
    reauth: (payload) => apiFetch("/api/reauth", { method: "POST", body: JSON.stringify(payload) }),
    changePassword: (payload) => apiFetch("/api/change-password", { method: "POST", body: JSON.stringify(payload) }),
    getPasswordPin: () => apiFetch("/api/me/password-pin", { cache: "no-store" }),
    setPasswordPin: (payload) => apiFetch("/api/me/password-pin", { method: "PUT", body: JSON.stringify(payload) }),
    removePasswordPin: (payload) => apiFetch("/api/me/password-pin", { method: "DELETE", body: JSON.stringify(payload) }),
    logoutOthers: () => apiFetch("/api/logout-others", { method: "POST" }),
    updateDisplayName: (payload) => apiFetch("/api/me/display-name", { method: "PUT", body: JSON.stringify(payload) }),
    updateHandle: (payload) => apiFetch("/api/me/handle", { method: "PUT", body: JSON.stringify(payload) }),
    updateStatus: (payload) => apiFetch("/api/me/status", { method: "PUT", body: JSON.stringify(payload) }),
    updateProfileSurfaces: (profileSurfaces) => apiFetch("/api/me/profile-surfaces", {
        method: "PUT",
        body: JSON.stringify({ profile_surfaces: profileSurfaces })
    }),
    getProfileImages: () => apiFetch("/api/me/profile-images"),
    getUserConnections: (userId, channelId, signal) => apiFetch(
        `/api/users/${encodeURIComponent(userId)}/connections${channelId ? "?channel=" + encodeURIComponent(channelId) : ""}`,
        { cache: "no-store", signal }
    ),
    getUserProfileImages: (userId, channelId, signal) => apiFetch(
        `/api/users/${encodeURIComponent(userId)}/profile-images${channelId ? `?channel=${encodeURIComponent(channelId)}` : ""}`,
        { cache: "no-store", signal }
    ),
    uploadProfileImage: (kind, file, crop) => apiFetch(`/api/me/profile-images/${kind}`, {
        method: "PUT",
        headers: { "Content-Type": file.type, ...(crop && { "X-Omexi-Image-Crop": JSON.stringify(crop) }) },
        body: file
    }),
    updateProfileImageCrop: (kind, crop, revision) => apiFetch(`/api/me/profile-images/${kind}`, {
        method: "PATCH", body: JSON.stringify({ crop, revision })
    }),
    removeProfileImage: (kind) => apiFetch(`/api/me/profile-images/${kind}`, { method: "DELETE" }),
    updateMessageSurface: (payload) => apiFetch("/api/me/message-surface", { method: "PUT", body: JSON.stringify(payload) }),
    getFriends: () => apiFetch("/api/friends"),
    getFriendCode: () => apiFetch("/api/me/friend-code", { cache: "no-store" }),
    changeFriendCode: (previous, disable) => apiFetch("/api/me/friend-code", {
        method: disable ? "DELETE" : "POST", body: JSON.stringify({ previous })
    }),
    searchFriendCodePeople: (query, signal) => apiFetch(
        `/api/me/friend-code/people?q=${encodeURIComponent(query)}`, { cache: "no-store", signal }
    ),
    setFriendCodeBlock: (id, block) => apiFetch(`/api/me/friend-code/blocked/${encodeURIComponent(id)}`, {
        method: block ? "PUT" : "DELETE"
    }),
    redeemFriendCode: (code) => apiFetch("/api/friends/code", { method: "POST", body: JSON.stringify({ code }) }),
    getFriendRequests: () => apiFetch("/api/friends/requests"),
    getFriendSuggestions: (limit = 6) => apiFetch(`/api/friends/suggestions?limit=${encodeURIComponent(limit)}`),
    createFriendRequest: (payload) => apiFetch("/api/friends/requests", { method: "POST", body: JSON.stringify(payload) }),
    cancelFriendRequest: (requestId) => apiFetch(`/api/friends/requests/${requestId}`, { method: "DELETE" }),
    acceptFriendRequest: (requestId) => apiFetch(`/api/friends/requests/${requestId}/accept`, { method: "POST" }),
    rejectFriendRequest: (requestId) => apiFetch(`/api/friends/requests/${requestId}/reject`, { method: "POST" }),
    getNotes: () => apiFetch("/api/notes"),
    addNote: (payload) => apiFetch("/api/notes", { method: "POST", body: JSON.stringify(payload) }),
    editNote: (noteId, payload) => apiFetch(`/api/notes/${noteId}`, { method: "PATCH", body: JSON.stringify(payload) }),
    deleteNote: (noteId) => apiFetch(`/api/notes/${noteId}`, { method: "DELETE" }),
    getDmConversations: () => apiFetch("/api/channels/dm", { cache: "no-store" }),
    getOrCreateDmChannel: (payload) => apiFetch("/api/channels/dm", { method: "POST", body: JSON.stringify(payload) }),
    closeDmConversation: (channelId) => apiFetch(`/api/channels/dm/${channelId}/sidebar`, { method: "DELETE" }),
    getServers: () => apiFetch("/api/servers", { cache: "no-store" }),
    createServer: (payload) => apiFetch("/api/servers", { method: "POST", body: JSON.stringify(payload) }),
    joinServer: (inviteCode) => apiFetch("/api/servers/join", { method: "POST", body: JSON.stringify({ invite_code: inviteCode }) }),
    leaveServer: (serverId) => apiFetch(`/api/servers/${encodeURIComponent(serverId)}/membership`, { method: "DELETE" }),
    deleteServer: (serverId) => apiFetch(`/api/servers/${encodeURIComponent(serverId)}`, { method: "DELETE" }),
    getServerChannels: (serverId) => apiFetch(`/api/servers/${encodeURIComponent(serverId)}/channels`, { cache: "no-store" }),
    createServerChannel: (serverId, name) => apiFetch(`/api/servers/${encodeURIComponent(serverId)}/channels`, {
        method: "POST", body: JSON.stringify({ name })
    }),
    deleteServerChannel: (serverId, channelId) => apiFetch(
        `/api/servers/${encodeURIComponent(serverId)}/channels/${encodeURIComponent(channelId)}`, { method: "DELETE" }
    ),
    getRuleAttachments: (serverId, before) =>
        apiFetch(`/api/servers/${encodeURIComponent(serverId)}/rule-attachments${before ? "?before=" + encodeURIComponent(before) : ""}`, { cache: "no-store" }),
    getServerRules: (serverId) => apiFetch(`/api/servers/${encodeURIComponent(serverId)}/rules`, { cache: "no-store" }),
    getServerOverview: (serverId) => apiFetch(`/api/servers/${encodeURIComponent(serverId)}/overview`, { cache: "no-store" }),
    updateServerOverview: (serverId, settings) => apiFetch(`/api/servers/${encodeURIComponent(serverId)}/overview`, {
        method: "PUT", body: JSON.stringify(settings)
    }),
    getServerChannelInvite: (serverId, channelId) => apiFetch(
        `/api/servers/${encodeURIComponent(serverId)}/channels/${encodeURIComponent(channelId)}/invites`,
        { method: "POST" }
    ),
    getServerMembers: (serverId, after = 0, q = "") => apiFetch(
        `/api/servers/${encodeURIComponent(serverId)}/members?after=${encodeURIComponent(after)}${q ? "&q=" + encodeURIComponent(q) : ""}`,
        { cache: "no-store" }
    ),
    getModerationMembers: (id, filters = {}) => apiFetch(
        moderationPath(id) + "/members?" + new URLSearchParams(filters),
        { cache: "no-store" }
    ),
    getModeration: id => apiFetch(moderationPath(id), { cache: "no-store" }),
    updateServerRules: (id, blocks) => apiFetch(moderationPath(id), {
        method: "PATCH", body: JSON.stringify({ blocks })
    }),
    moderateMember: (id, action) => apiFetch(moderationPath(id) + "/actions", {
        method: "POST", body: JSON.stringify(action)
    }),
    acknowledgeWarning: (id, warningId) => apiFetch(moderationPath(id) + "/ack", {
        method: "POST", body: JSON.stringify({ id: warningId })
    }),
    getModerationEntries: (id, section, before) => apiFetch(
        moderationPath(id) + "/" + encodeURIComponent(section) + (before ? "?before=" + encodeURIComponent(before) : ""),
        { cache: "no-store" }
    ),
    getGroupLayoutTemplates: () => apiFetch("/api/group-layout-templates"),
    createGroupLayoutTemplate: (payload) => apiFetch("/api/group-layout-templates", { method: "POST", body: JSON.stringify(payload) }),
    getGroups: () => apiFetch("/api/groups", { cache: "no-store" }),
    createGroup: (payload) => apiFetch("/api/groups", { method: "POST", body: JSON.stringify(payload) }),
    joinGroup: (payload) => apiFetch("/api/groups/join", { method: "POST", body: JSON.stringify(payload) }),
    updateGroup: (groupId, payload) =>
        apiFetch(`/api/groups/${groupId}`, { method: "PATCH", body: JSON.stringify(payload) }),
    getGroupMembers: (groupId) => apiFetch(`/api/groups/${groupId}/members`),
    getChannelMessages: (channelId) => apiFetch(`/api/channels/${channelId}/messages`),
    getMentionPeople: (channelId, term, signal) => apiFetch(
        `/api/channels/${channelId}/mentions?q=${encodeURIComponent(term)}`, { signal, cache: "no-store" }
    ),
    sendChannelMessage: (channelId, payload) =>
        apiFetch(`/api/channels/${channelId}/messages`, { method: "POST", body: JSON.stringify(payload) }),
    editChannelMessage: (channelId, messageId, payload) =>
        apiFetch(`/api/channels/${channelId}/messages/${messageId}`, { method: "PATCH", body: JSON.stringify(payload) }),
    deleteChannelMessage: (channelId, messageId) =>
        apiFetch(`/api/channels/${channelId}/messages/${messageId}`, { method: "DELETE" }),
    forgotPassword: (payload) => apiFetch("/api/forgot-password", { method: "POST", body: JSON.stringify(payload) }),
    forgotUsername: (payload) => apiFetch("/api/forgot-username", { method: "POST", body: JSON.stringify(payload) }),
    verifyReset: (payload) => apiFetch("/api/verify-reset", { method: "POST", body: JSON.stringify(payload) })
};

window.omexiApi = api;




