(() => {
    "use strict";

    const storagePrefix = "omexi_dm_chat_background";

    function readBackground(key) {
        try {
            return JSON.parse(localStorage.getItem(key));
        } catch {
            return null;
        }
    }

    function mount(thread) {
        const dialog = document.getElementById("dm-settings-dialog");
        const openButton = document.querySelector("[data-dm-settings-open]");
        const form = dialog.querySelector("form");
        const submit = form.querySelector('[type="submit"]');
        const contact = dialog.querySelector("#dm-settings-contact");
        const error = form.querySelector("[data-dm-settings-error]");
        const backgrounds = window.omexiGroupChatBackground;
        const editor = backgrounds.mount(dialog.querySelector("[data-dm-settings-background]"), { idPrefix: "dm-chat" });
        let activeConversation = null;

        function dismiss() {
            if (!dialog.open) return;
            window.omexiColourPicker?.dismissWithin(dialog);
            dialog.close();
        }

        editor.connect(() => {
            const { dirty, valid } = editor.getChanges();
            submit.disabled = !dirty || !valid;
            error.hidden = true;
        });

        openButton.addEventListener("click", () => {
            if (!activeConversation || dialog.open) return;
            contact.textContent = activeConversation.label;
            editor.load(activeConversation.background);
            dialog.showModal();
        });

        form.addEventListener("submit", (event) => {
            event.preventDefault();
            const { dirty, valid, background } = editor.getChanges();
            if (!activeConversation || !dirty || !valid) return;
            try {
                if (background) localStorage.setItem(activeConversation.key, JSON.stringify(background));
                else localStorage.removeItem(activeConversation.key);
            } catch {
                error.textContent = "Could not save the chat background on this device.";
                error.hidden = false;
                return;
            }
            activeConversation.background = background;
            backgrounds.apply(thread, background);
            dismiss();
        });

        dialog.querySelectorAll("[data-dm-settings-dismiss]").forEach((button) => button.addEventListener("click", dismiss));
        window.addEventListener("omexi:view-changing", ({ detail }) => {
            if (detail.previousView === "dm") dismiss();
        });

        function clear() {
            if (!activeConversation) return;
            dismiss();
            activeConversation = null;
            openButton.hidden = true;
            backgrounds.apply(thread, null);
        }

        function setConversation(account, id, label) {
            clear();
            if (!Number.isSafeInteger(id) || id < 1) return;
            const key = `${storagePrefix}:${account}:${id}`;
            const background = readBackground(key);
            activeConversation = { key, label, background };
            openButton.hidden = false;
            backgrounds.apply(thread, background);
        }

        return { setConversation, clear };
    }

    window.omexiDmSettings = Object.freeze({ mount });
})();
