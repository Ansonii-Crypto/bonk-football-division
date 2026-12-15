(() => {
    "use strict";

    const actions = [
        {
            key: "password",
            title: "Password",
            copy: "Changing your password also signs you out on other devices.",
            button: "Change password",
            success: "Password changed. You’re still signed in here."
        },
        {
            key: "sessions",
            title: "Other sessions",
            copy: "Sign out everywhere else and stay signed in here.",
            button: "Sign out other devices",
            success: "Other devices have been signed out."
        }
    ];

    function mount(host, api) {
        let active = null;
        host.innerHTML = actions.map(({ key, title, copy, button }) => `
            <section class="account-security-row" aria-labelledby="security-${key}-title">
                <div class="account-security-summary">
                    <div>
                        <h4 class="user-settings-label" id="security-${key}-title">${title}</h4>
                        <p class="user-settings-copy">${copy}</p>
                    </div>
                    <button type="button" class="user-settings-media-button" data-security-open="${key}"
                        aria-expanded="false" aria-controls="security-${key}-editor">${button}</button>
                </div>
                <div id="security-${key}-editor" hidden></div>
                <p class="user-settings-copy" role="status"></p>
            </section>`).join("");
        const rows = Array.from(host.querySelectorAll(".account-security-row"));
        const triggers = rows.map(row => row.querySelector("[data-security-open]"));

        function reset() {
            if (active) {
                active.form.reset();
                active.editor.hidden = true;
                active.editor.replaceChildren();
                active.trigger.setAttribute("aria-expanded", "false");
                active.trigger.hidden = false;
                active = null;
            }
            triggers.forEach(button => { button.disabled = false; });
            rows.forEach(row => { row.querySelector("[role=status]").textContent = ""; });
        }

        function edit(action, index) {
            reset();
            const trigger = triggers[index];
            const editor = rows[index].querySelector("#security-" + action.key + "-editor");
            const password = action.key === "password";
            editor.innerHTML = `
                <form method="post" aria-label="${action.button}" novalidate>
                    <label>
                        <span class="user-settings-label">Current password</span>
                        <input class="user-settings-input" type="password" autocomplete="current-password" name="current" required>
                    </label>
                    ${password ? `<div class="account-security-pair">
                        <label>
                            <span class="user-settings-label">New password</span>
                            <input class="user-settings-input" type="password" autocomplete="new-password"
                                name="next" minlength="8" required aria-describedby="security-password-help">
                            <span class="user-settings-copy" id="security-password-help">Use at least 8 characters.</span>
                        </label>
                        <label>
                            <span class="user-settings-label">Confirm new password</span>
                            <input class="user-settings-input" type="password" autocomplete="new-password" name="repeat" required>
                        </label>
                    </div>` : ""}
                    <p class="user-settings-copy" role="alert"></p>
                    <div class="account-security-actions">
                        <button type="button" class="user-settings-media-button" data-security-cancel>Cancel</button>
                        <button type="submit" class="user-settings-link" data-security-confirm>${action.button}</button>
                    </div>
                </form>`;
            const form = editor.querySelector("form");
            const { current, next, repeat } = form.elements;
            const error = form.querySelector("[role=alert]");
            const submit = form.querySelector("[data-security-confirm]");
            const cancel = form.querySelector("[data-security-cancel]");
            const finish = () => { reset(); trigger.focus(); };
            active = { editor, trigger, form };
            trigger.setAttribute("aria-expanded", "true");
            trigger.hidden = true;
            editor.hidden = false;
            current.focus();

            function invalid(field, message) {
                error.textContent = message;
                field.setAttribute("aria-invalid", "true");
                field.focus();
            }
            function lock(value) {
                form.setAttribute("aria-busy", String(value));
                for (const control of [...triggers, ...form.elements]) control.disabled = value;
                submit.textContent = value ? "Please wait…" : action.button;
            }
            form.addEventListener("input", () => {
                error.textContent = "";
                for (const field of form.elements) field.removeAttribute("aria-invalid");
            });
            cancel.addEventListener("click", finish);
            form.addEventListener("keydown", event => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                if (!cancel.disabled) finish();
            });
            form.addEventListener("submit", async event => {
                event.preventDefault();
                if (active?.form !== form || submit.disabled) return;
                if (!current.value) return invalid(current, "Enter your current password.");
                if (password && next.value.length < 8) return invalid(next, "Use at least 8 characters for your new password.");
                if (password && next.value !== repeat.value) return invalid(repeat, "The new passwords don’t match.");
                lock(true);
                error.textContent = "";
                try {
                    await api.reauth({ password: current.value });
                    // Changing pages during verification must cancel the second request.
                    if (active?.form !== form) return;
                    if (password) await api.changePassword({ newPassword: next.value });
                    else await api.logoutOthers();
                    if (active?.form !== form) return;
                    finish();
                    rows[index].querySelector("[role=status]").textContent = action.success;
                } catch (reason) {
                    if (active?.form !== form) return;
                    lock(false);
                    current.value = "";
                    if (reason.message === "Invalid credentials") invalid(current, "The current password is incorrect.");
                    else {
                        error.textContent = reason.message || "Could not complete this change. Try again.";
                        current.focus();
                    }
                }
            });
        }

        triggers.forEach((trigger, index) => trigger.addEventListener("click", () => edit(actions[index], index)));
        return { reset };
    }

    window.omexiAccountSecurity = Object.freeze({ mount });
})();
