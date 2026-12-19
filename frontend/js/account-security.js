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
            key: "pin",
            title: "Password-change PIN",
            copy: "Set a six-character PIN to change your password while you’re signed in.",
            button: "Manage PIN",
            submit: "Save PIN",
            success: "Password-change PIN saved."
        },
        {
            key: "sessions",
            title: "Other sessions",
            copy: "Sign out everywhere else and stay signed in here.",
            button: "Sign out other devices",
            success: "Other devices have been signed out."
        }
    ];
    const pinPattern = /^[A-Za-z0-9]{6}$/;

    const pinLength = 6;

    function pinField(name, label, help = "") {
        const helpId = "security-" + name + "-help";
        const boxesId = "security-" + name + "-boxes";
        const visibilityLabel = name === "repeatPin" ? "PIN confirmation" : "PIN";
        return `<fieldset class="account-security-pin" data-pin-field="${name}"${help ? ` aria-describedby="${helpId}"` : ""}>
            <legend class="user-settings-label">${label}</legend>
            <div class="account-security-pin-entry">
                <div class="account-security-pin-boxes" id="${boxesId}">
                    ${Array.from({ length: pinLength }, (_, index) => `
                        <input class="user-settings-input" type="password" data-pin-character maxlength="${pinLength}"
                            aria-label="${label}, character ${index + 1} of ${pinLength}"
                            autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" pattern="[A-Za-z0-9]" required>
                    `).join("")}
                </div>
                <button type="button" class="account-security-pin-visibility" data-pin-visibility="${visibilityLabel}"
                    aria-label="Show ${visibilityLabel}" title="Show ${visibilityLabel}" aria-controls="${boxesId}">
                    <svg data-pin-eye viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/>
                        <circle cx="12" cy="12" r="2.5"/>
                    </svg>
                    <svg data-pin-eye-off viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M3 3l18 18M10.6 6.1C17.5 5.1 22 12 22 12a15 15 0 0 1-3.3 3.7M6.5 7.6A15.8 15.8 0 0 0 2 12s3.5 6 10 6a10.8 10.8 0 0 0 4.3-.9M10.2 10.2a2.5 2.5 0 0 0 3.6 3.6"/>
                    </svg>
                </button>
            </div>
            ${help ? `<span class="user-settings-copy" id="${helpId}">${help}</span>` : ""}
        </fieldset>`;
    }

    function bindPin(field) {
        if (!field) return null;
        const boxes = [...field.querySelectorAll("[data-pin-character]")];
        const visibilityButton = field.querySelector("[data-pin-visibility]");

        function setVisible(visible) {
            for (const box of boxes) box.type = visible ? "text" : "password";
            const action = (visible ? "Hide " : "Show ") + visibilityButton.dataset.pinVisibility;
            visibilityButton.toggleAttribute("data-pin-visible", visible);
            visibilityButton.setAttribute("aria-label", action);
            visibilityButton.title = action;
        }

        visibilityButton.addEventListener("click", () => setVisible(boxes[0].type === "password"));

        function fillBoxes(text, index) {
            const characters = text.replace(/\s/g, "").slice(0, pinLength);
            if (!/^[A-Za-z0-9]+$/.test(characters)) return false;
            // Full PINs replace the row. Shorter text starts in the selected box.
            const start = characters.length === pinLength ? 0 : index;
            const inserted = characters.slice(0, pinLength - start);
            [...inserted].forEach((character, offset) => { boxes[start + offset].value = character; });
            field.dispatchEvent(new Event("input", { bubbles: true }));
            boxes[Math.min(start + inserted.length, pinLength - 1)].focus();
            return true;
        }

        for (const [index, box] of boxes.entries()) {
            box.addEventListener("focus", () => box.select());
            box.addEventListener("beforeinput", event => {
                const text = event.dataTransfer?.getData("text/plain") || event.data;
                if (!event.cancelable || event.isComposing || !text || text.length < 2) return;
                event.preventDefault();
                fillBoxes(text, index);
            });
            box.addEventListener("input", event => {
                // Some keyboards and autofill apply text without a cancellable beforeinput.
                if (box.value.length > 1 && fillBoxes(event.data || box.value, index)) return;
                if (box.value && !/^[A-Za-z0-9]$/.test(box.value)) box.value = "";
                if (box.value) boxes[index + 1]?.focus();
            });
            box.addEventListener("keydown", event => {
                if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                if (event.key === "Backspace" && !box.value && index > 0) {
                    event.preventDefault();
                    boxes[index - 1].value = "";
                    boxes[index - 1].dispatchEvent(new Event("input", { bubbles: true }));
                    boxes[index - 1].focus();
                } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                    const next = boxes[index + (event.key === "ArrowLeft" ? -1 : 1)];
                    if (!next) return;
                    event.preventDefault();
                    next.focus();
                }
            });
            box.addEventListener("paste", event => {
                const text = event.clipboardData?.getData("text/plain");
                if (!text) return;
                event.preventDefault();
                fillBoxes(text, index);
            });
        }

        return {
            field,
            get value() { return boxes.map(box => box.value).join(""); },
            clear() {
                boxes.forEach(box => { box.value = ""; });
                setVisible(false);
            },
            get errorTarget() { return boxes.find(box => !box.value) || boxes[0]; }
        };
    }

    function mount(host, api) {
        let active = null;
        let pinConfigured = null;
        let pinRevision = 0;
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
        const pinTrigger = host.querySelector('[data-security-open="pin"]');

        function setPinConfigured(value) {
            pinConfigured = value;
            pinTrigger.textContent = value ? "Manage PIN" : "Set up PIN";
            active?.updatePinFields();
        }

        async function refresh() {
            const revision = ++pinRevision;
            try {
                const { configured } = await api.getPasswordPin();
                if (revision === pinRevision) setPinConfigured(configured === true);
            } catch {
                // Password and session controls still work if PIN status is unavailable.
            }
        }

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
            const managePin = action.key === "pin";
            const submitLabel = action.submit || action.button;
            editor.innerHTML = `
                <form method="post" aria-label="${action.button}" novalidate>
                    ${password ? `<label hidden>
                        <span class="user-settings-label">Verify with</span>
                        <select class="user-settings-input" name="method">
                            <option value="password">Current password</option>
                            <option value="pin">Password-change PIN</option>
                        </select>
                    </label>` : ""}
                    <label>
                        <span class="user-settings-label">Current password</span>
                        <input class="user-settings-input" type="password" autocomplete="current-password" name="current" required>
                    </label>
                    ${password ? pinField("pin", "Password-change PIN") : ""}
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
                    ${managePin ? `<div class="account-security-pair">
                        ${pinField("pin", "New PIN", "Enter or paste six letters or numbers. Uppercase and lowercase count as different characters.")}
                        ${pinField("repeatPin", "Confirm PIN")}
                    </div>` : ""}
                    <p class="user-settings-copy" role="alert"></p>
                    <div class="account-security-actions">
                        ${managePin ? `<button type="button" class="user-settings-media-button account-security-remove"
                            data-security-remove-pin hidden>Remove PIN</button>` : ""}
                        <button type="button" class="user-settings-media-button" data-security-cancel>Cancel</button>
                        <button type="submit" class="user-settings-link" data-security-confirm>${submitLabel}</button>
                    </div>
                </form>`;
            const form = editor.querySelector("form");
            const { current, next, repeat, method } = form.elements;
            const pin = bindPin(form.querySelector('[data-pin-field="pin"]'));
            const repeatPin = bindPin(form.querySelector('[data-pin-field="repeatPin"]'));
            const error = form.querySelector("[role=alert]");
            const submit = form.querySelector("[data-security-confirm]");
            const cancel = form.querySelector("[data-security-cancel]");
            const remove = form.querySelector("[data-security-remove-pin]");
            const finish = () => { reset(); trigger.focus(); };
            let busy = false;

            function updatePinFields() {
                if (method) {
                    const available = pinConfigured === true;
                    method.closest("label").hidden = !available;
                    method.disabled = busy || !available;
                    if (!available && method.value === "pin") {
                        method.value = "password";
                        pin.clear();
                    }
                    const usePin = method.value === "pin";
                    current.closest("label").hidden = usePin;
                    current.disabled = busy || usePin;
                    pin.field.hidden = !usePin;
                    pin.field.disabled = busy || !usePin;
                }
                if (remove) {
                    remove.hidden = pinConfigured !== true;
                    remove.disabled = busy || remove.hidden;
                }
            }

            active = { editor, trigger, form, updatePinFields };
            trigger.setAttribute("aria-expanded", "true");
            trigger.hidden = true;
            editor.hidden = false;
            updatePinFields();
            current.focus();
            if (password || managePin) void refresh();

            function invalid(field, message) {
                error.textContent = message;
                field.setAttribute("aria-invalid", "true");
                field.focus();
            }
            function lock(value) {
                busy = value;
                form.setAttribute("aria-busy", String(value));
                for (const control of [...triggers, ...form.elements]) control.disabled = value;
                submit.textContent = value ? "Please wait…" : submitLabel;
                updatePinFields();
            }
            function clearError() {
                error.textContent = "";
                for (const field of form.elements) field.removeAttribute("aria-invalid");
            }
            form.addEventListener("input", clearError);
            method?.addEventListener("change", () => {
                current.value = "";
                pin.clear();
                clearError();
                updatePinFields();
            });
            cancel.addEventListener("click", finish);
            form.addEventListener("keydown", event => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                if (!cancel.disabled) finish();
            });
            async function submitChange(removing = false) {
                if (active?.form !== form || busy) return;
                const usePin = method?.value === "pin";
                if (!usePin && !current.value) return invalid(current, "Enter your current password.");
                if ((usePin || (managePin && !removing)) && !pinPattern.test(pin.value)) {
                    return invalid(pin.errorTarget, "Enter a PIN of exactly six letters or numbers.");
                }
                if (managePin && !removing && pin.value !== repeatPin.value) {
                    return invalid(repeatPin.errorTarget, "The PINs don’t match.");
                }
                if (password && next.value.length < 8) return invalid(next, "Use at least 8 characters for your new password.");
                if (password && next.value !== repeat.value) return invalid(repeat, "The new passwords don’t match.");
                lock(true);
                error.textContent = "";
                try {
                    if (managePin) {
                        if (removing) await api.removePasswordPin({ password: current.value });
                        else await api.setPasswordPin({ password: current.value, pin: pin.value });
                        ++pinRevision;
                        setPinConfigured(!removing);
                    } else if (usePin) {
                        await api.changePassword({ newPassword: next.value, pin: pin.value });
                    } else {
                        await api.reauth({ password: current.value });
                        // Changing pages during verification must cancel the second request.
                        if (active?.form !== form) return;
                        if (password) await api.changePassword({ newPassword: next.value });
                        else await api.logoutOthers();
                    }
                    if (active?.form !== form) return;
                    finish();
                    rows[index].querySelector("[role=status]").textContent = removing ? "Password-change PIN removed." : action.success;
                } catch (reason) {
                    if (active?.form !== form) return;
                    lock(false);
                    if (usePin) pin.clear();
                    else current.value = "";
                    const credential = usePin ? pin.errorTarget : current;
                    const badCredential = reason.message === "Invalid credentials" || (usePin && reason.message === "Invalid PIN");
                    const message = badCredential
                        ? (usePin ? "The PIN is incorrect." : "The current password is incorrect.")
                        : reason.message || "Could not complete this change. Try again.";
                    invalid(credential, message);
                }
            }
            form.addEventListener("submit", event => {
                event.preventDefault();
                void submitChange();
            });
            remove?.addEventListener("click", () => void submitChange(true));
        }

        triggers.forEach((trigger, index) => trigger.addEventListener("click", () => edit(actions[index], index)));
        return { reset, refresh };
    }

    window.omexiAccountSecurity = Object.freeze({ mount });
})();
