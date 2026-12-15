(() => {
    "use strict";

    // Warnings belong to the recipient. Fetch them on entry and reconnect so
    // a missed WebSocket event never loses a warning or a timeout.
    function mount(host, onAccessChange) {
        const api = window.omexiApi;
        let serverId = null;
        let revision = 0;
        let timer;
        let until = null;
        let priority = 0;

        function show(title, message) {
            const row = document.createElement("div");
            const text = document.createElement("div");
            const heading = document.createElement("strong");
            heading.textContent = title;
            text.append(heading);
            if (message) {
                const copy = document.createElement("p");
                copy.textContent = message;
                text.append(copy);
            }
            row.append(text);
            host.append(row);
            return row;
        }

        function display(data) {
            host.replaceChildren();
            const warning = data.warnings[0];
            if (warning) {
                const row = show("Private warning · " + new Date(warning.created_at).toLocaleString(), warning.reason);
                const button = document.createElement("button");
                button.type = "button";
                button.className = "server-dialog-action";
                button.dataset.ackWarning = warning.id;
                button.textContent = "Acknowledge";
                row.append(button);
                button.addEventListener("click", async () => {
                    const current = serverId;
                    const before = revision;
                    button.disabled = true;
                    try {
                        await api.acknowledgeWarning(current, warning.id);
                    } catch (error) {
                        if (error.status !== 404) {
                            button.textContent = "Retry acknowledgement";
                            button.disabled = false;
                            return;
                        }
                    }
                    if (current === serverId && before === revision) void refresh();
                });
            }
            if (until) show("Timed out until " + new Date(until).toLocaleString(), data.timeout_reason);
            host.hidden = !host.childElementCount;
        }

        async function refresh() {
            if (!serverId) return;
            const request = ++revision;
            try {
                const data = await api.getModeration(serverId);
                if (request !== revision) return;
                clearTimeout(timer);
                const changed = until !== data.timeout_until;
                until = data.timeout_until;
                priority = data.priority;
                display(data);
                if (until) {
                    // Use server time so a device with an incorrect clock unlocks on time.
                    const delay = Math.max(1000, Math.min(2147483647, until - data.server_time + 150));
                    timer = setTimeout(refresh, delay);
                }
                if (changed) onAccessChange(serverId, data.permissions);
            } catch (error) {
                if (request !== revision || [401, 403, 404].includes(error.status)) return;
                clearTimeout(timer);
                timer = setTimeout(refresh, 15000);
            }
        }

        function select(id) {
            if (id === serverId) return;
            revision++;
            clearTimeout(timer);
            serverId = id;
            until = null;
            priority = 0;
            host.hidden = true;
            host.replaceChildren();
            if (id) void refresh();
        }

        function apply(permissions) {
            return until ? { ...permissions, timeout_until: until, send_messages: false, edit_own: false } : permissions;
        }

        return { select, refresh, apply, get priority() { return priority; } };
    }
    window.omexiServerNotices = { mount };
})();
