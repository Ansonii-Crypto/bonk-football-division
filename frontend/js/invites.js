(() => {
    "use strict";

    // Share a single modal between group cards, group chats and server channels.
    const shareDialog = document.getElementById("server-invite-dialog");
    const code = shareDialog.querySelector("input");
    const copy = shareDialog.querySelector("[data-server-copy]");
    const status = shareDialog.querySelector("[data-server-copy-status]");
    let revision = 0;

    async function share(name, getCode) {
        if (shareDialog.open) return;
        const current = ++revision;
        shareDialog.querySelector("h2").textContent = "Invite to " + name;
        code.value = "";
        copy.disabled = true;
        status.textContent = "Getting invite code…";
        status.hidden = false;
        shareDialog.showModal();
        try {
            const invite = await getCode();
            if (!shareDialog.open || current !== revision) return;
            if (!invite) throw new Error("The invite is unavailable. Try again once connected.");
            code.value = invite;
            copy.disabled = false;
            status.hidden = true;
        } catch (error) {
            if (shareDialog.open && current === revision) {
                status.textContent = error.message || "Could not get an invite code.";
            }
        }
    }

    code.addEventListener("click", () => code.select());
    shareDialog.querySelector("[data-server-invite-close]").addEventListener("click", () => shareDialog.close());
    copy.addEventListener("click", async () => {
        const current = revision;
        try {
            await navigator.clipboard.writeText(code.value);
            if (!shareDialog.open || current !== revision) return;
            status.textContent = "Invite code copied.";
        } catch {
            if (!shareDialog.open || current !== revision) return;
            code.focus();
            code.select();
            status.textContent = "Invite code selected. Copy the highlighted text.";
        }
        status.hidden = false;
    });

    const dialog = document.getElementById("server-dialog");
    const title = dialog.querySelector("h2");
    const joinForm = dialog.querySelector('[data-server-panel="join"]');
    const createForm = dialog.querySelector("[data-group-create-modal]");
    const joinSubmit = joinForm.querySelector('[type="submit"]');
    let session;

    function showPanel(panel) {
        for (const element of dialog.querySelectorAll("[data-server-panel]")) {
            element.hidden = element.dataset.serverPanel !== panel;
        }
        const verb = { choose: "Add", join: "Join", create: "Create" }[panel];
        title.textContent = verb + " a " + session.kind;
        if (!dialog.open) dialog.showModal();
        dialog.querySelector('[data-server-panel="' + panel + '"] :is(input, button)').focus();
    }

    function open(options) {
        if (dialog.open) return;
        session = options;
        joinSubmit.textContent = "Join " + options.kind;
        for (const form of [joinForm, createForm]) {
            form.reset();
            form.querySelector('[role="alert"]').hidden = true;
            for (const element of form.elements) element.disabled = false;
        }
        showPanel("choose");
    }

    dialog.querySelector("[data-server-close]").addEventListener("click", () => dialog.close());
    for (const button of dialog.querySelectorAll("[data-server-panel-target]")) {
        button.addEventListener("click", () => {
            const panel = button.dataset.serverPanelTarget;
            if (panel === "create" && session.kind === "server") {
                dialog.close();
                session.create();
            } else {
                showPanel(panel);
            }
        });
    }

    for (const form of [joinForm, createForm]) {
        const error = form.querySelector('[role="alert"]');
        const input = form.querySelector("input");
        input.addEventListener("input", () => { error.hidden = true; });
        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            if (input.disabled) return;
            const value = input.value.trim();
            if (!value) return input.focus();
            const active = session;
            error.hidden = true;
            for (const element of form.elements) element.disabled = true;
            try {
                const result = await (form === joinForm ? active.join(value) : active.create(value));
                // Closing during the request must not steal focus from another chat.
                if (active !== session || !dialog.open) return;
                dialog.close();
                active.enter(result);
            } catch (failure) {
                if (active !== session || !dialog.open) return;
                error.textContent = failure.message || "Could not complete the request. Please try again.";
                error.hidden = false;
                for (const element of form.elements) element.disabled = false;
                input.focus();
                input.select();
            }
        });
    }

    window.addEventListener("omexi:view-changing", () => {
        if (shareDialog.open) shareDialog.close();
        if (dialog.open) dialog.close();
    });
    window.omexiInvites = Object.freeze({ share, open });
})();
