(() => {
    if (window.__omexiMainLoaded) {
        return;
    }
    window.__omexiMainLoaded = true;

    const api = window.omexiApi;

const tabs = document.querySelectorAll(".tab");
const panels = document.querySelectorAll(".panel");
const revealToggleSelector = "[data-role=\"show-password\"]";
const bindShowPassword = (form) => {
    if (!form) {
        return;
    }
    const toggle = form.querySelector(revealToggleSelector);
    const passwordInput = form.querySelector("input[name=\"password\"]");
    if (!toggle || !passwordInput) {
        return;
    }
    toggle.addEventListener("change", () => {
        passwordInput.type = toggle.checked ? "text" : "password";
    });
};
const signInForm = document.getElementById("signin");
const signUpForm = document.getElementById("signup");
const recoveryForm = document.getElementById("recovery");
const recoverySteps = document.querySelectorAll(".recovery-step");
const recoveryTitle = document.querySelectorAll("[data-recovery-title]");
const recoveryNote = document.querySelectorAll("[data-recovery-note]");
const recoveryResult = document.querySelector("[data-recovery-result]");
const recoveryVerifyButton = document.querySelector("[data-recovery-verify]");
const rememberedHandleKey = "omexi_remembered_handle";
const rememberedUsernameKey = "omexi_remembered_username";
const rememberedDiscriminatorKey = "omexi_remembered_discriminator";
const legacyKeys = ["omexi_users"];

const viewTriggers = document.querySelectorAll("[data-view-target]");
const views = document.querySelectorAll("[data-view]");
const viewContainer = document.querySelector(".page.home");
const userNameLabels = document.querySelectorAll("[data-user-name]");
const userHandleLabels = document.querySelectorAll("[data-user-handle]");
const statusInputs = document.querySelectorAll("[data-user-status-input]");
const statusLabels = document.querySelectorAll("[data-user-status]");
const dmLists = document.querySelectorAll(".dm-list");
const stats = document.querySelectorAll(".stat");
const dmFocusItems = document.querySelectorAll("[data-dm-focus]");
const dmHomeButton = document.querySelector(".dm-nav-item[data-view-target=\"home\"]");
const signOutLink = document.querySelector(".ghost[href=\"/login.html\"]");
const serverOrbIcons = document.querySelectorAll(".server-orb-icon");

const ACTIVE_VIEW_KEY = "omexi_active_view";
const ACTIVE_USER_STORAGE_KEY = "omexi_active_user";
const DM_FOCUS_KEY = "omexi_dm_focus";
const RECOVERY_TYPE_KEY = "omexi_recovery_type";

const usernamePattern = /^(?=.{3,20}$)(?=.*[A-Za-z0-9])[A-Za-z0-9][A-Za-z0-9_.-]*[A-Za-z0-9_]$/;
const discriminatorPattern = /^\d{4}$/;

legacyKeys.forEach((key) => localStorage.removeItem(key));

serverOrbIcons.forEach((icon) => {
    icon.addEventListener("error", () => {
        const parent = icon.closest(".server-orb");
        if (parent) {
            parent.classList.add("is-fallback");
        }
    });
});

const setActiveView = (value) => localStorage.setItem(ACTIVE_VIEW_KEY, value);
const getActiveView = () => localStorage.getItem(ACTIVE_VIEW_KEY) || "home";
const getStoredActiveUser = () => {
    try {
        const raw = localStorage.getItem(ACTIVE_USER_STORAGE_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (error) {
        return null;
    }
};
const getStorageScopeSuffix = (activeUser = getStoredActiveUser()) => {
    if (activeUser?.id != null && activeUser.id !== "") {
        return `id:${String(activeUser.id)}`;
    }
    const username = String(activeUser?.username || activeUser?.displayName || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_.-]+/g, "-");
    const discriminator = String(activeUser?.discriminator || "0000")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_.-]+/g, "-") || "0000";
    return username ? `handle:${username}#${discriminator}` : "guest";
};
const getScopedStorageKey = (baseKey) => `${baseKey}:${getStorageScopeSuffix()}`;
const getDmFocus = () => localStorage.getItem(getScopedStorageKey(DM_FOCUS_KEY)) || "";
const setDmFocus = (value) => localStorage.setItem(getScopedStorageKey(DM_FOCUS_KEY), value);
const setRecoveryType = (value) => sessionStorage.setItem(RECOVERY_TYPE_KEY, value);
const getRecoveryType = () => sessionStorage.getItem(RECOVERY_TYPE_KEY) || "password";
const transientAccountKeys = [DM_FOCUS_KEY, "omexi_group_active", "omexi_friend_requests"];
const sleep = (ms) =>
    new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
const storeActiveUser = (user) => {
    if (!user) {
        return;
    }
    const username = user.username || user.display_name || "";
    const displayName = user.display_name || username;
    const discriminator = user.discriminator || "0000";
    try {
        localStorage.setItem(
            ACTIVE_USER_STORAGE_KEY,
            JSON.stringify({
                id: user.id ?? null,
                username,
                displayName,
                discriminator,
                status_text: user.status_text || ""
            })
        );
    } catch (error) {}
};
const clearAuthClientState = async (departingUser) => {
    const scope = getStorageScopeSuffix(departingUser);
    try {
        if (getStorageScopeSuffix() === scope) {
            localStorage.removeItem(ACTIVE_USER_STORAGE_KEY);
            localStorage.removeItem(ACTIVE_VIEW_KEY);
        }
        for (const key of transientAccountKeys) localStorage.removeItem(`${key}:${scope}`);
    } catch (error) {}
    if (departingUser?.id != null) await window.omexiGroupMemberships?.clear(departingUser.id);
};
const fetchAuthedUser = async (attempts = 1, retryDelayMs = 150) => {
    if (!api) {
        return null;
    }
    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
        try {
            const result = await api.me();
            storeActiveUser(result?.user);
            return result?.user || null;
        } catch (error) {
            lastError = error;
            if (error?.status !== 401 || attempt >= attempts) {
                throw error;
            }
            await sleep(retryDelayMs * attempt);
        }
    }
    throw lastError || new Error("Unable to load authenticated user.");
};

const setError = (id, message) => {
    const el = document.getElementById(id);
    if (!el) {
        return;
    }
    el.textContent = message;
    el.classList.toggle("is-visible", Boolean(message));
};

const setFieldError = (input, errorId, message) => {
    setError(errorId, message);
    if (!input) {
        return;
    }
    if (message) {
        input.classList.add("is-invalid");
        setTimeout(() => input.classList.remove("is-invalid"), 450);
    }
};

const clearFormErrors = (form) => {
    if (!form) {
        return;
    }
    form.querySelectorAll(".error").forEach((el) => {
        el.textContent = "";
        el.classList.remove("is-visible");
    });
    form.querySelectorAll(".is-invalid").forEach((el) => {
        el.classList.remove("is-invalid");
    });
};

const activateAuthPanel = (panelId) => {
    const targetPanel = document.getElementById(panelId);
    if (!targetPanel) {
        return;
    }
    panels.forEach((panel) => {
        panel.classList.toggle("is-active", panel.id === panelId);
    });
    tabs.forEach((tab) => {
        const matches = tab.getAttribute("data-panel") === panelId;
        tab.classList.toggle("is-active", matches);
        tab.setAttribute("aria-selected", matches ? "true" : "false");
    });
};

const activateRecoveryStep = (step) => {
    recoverySteps.forEach((panel) => {
        panel.classList.toggle("is-active", panel.getAttribute("data-step") === step);
    });
};

const updateRecoveryCopy = () => {
    const type = getRecoveryType();
    const title = type === "username" ? "Find your handle" : "Reset your password";
    const note =
        type === "username"
            ? "Enter your email. We will send your username and discriminator if an account matches."
            : "Enter your email. We will send a verification code.";
    const result =
        type === "username"
            ? "If an account matches, we sent your handle."
            : "Your password has been reset.";

    recoveryTitle.forEach((node) => {
        node.textContent = title;
    });
    recoveryNote.forEach((node) => {
        node.textContent = note;
    });
    if (recoveryResult) {
        recoveryResult.textContent = result;
    }
};

let statusUpdateTimer = null;
let lastStatusText = "";
const marqueeAnimations = new WeakMap();

const updateStatusMarquee = () => {
    statusLabels.forEach((label) => {
        if (!label) {
            return;
        }
        const text = (label.dataset.statusText || label.textContent || "").trim();
        let span = label.querySelector(".dm-status-text");
        if (!span) {
            span = document.createElement("span");
            span.className = "dm-status-text";
            label.textContent = "";
            label.appendChild(span);
        }
        if (span.textContent !== text) {
            span.textContent = text;
        }

        if (!text) {
            const existing = marqueeAnimations.get(label);
            if (existing) {
                existing.cancel();
                marqueeAnimations.delete(label);
            }
            return;
        }

        const existing = marqueeAnimations.get(label);
        if (existing) {
            existing.cancel();
            marqueeAnimations.delete(label);
        }

        const containerWidth = label.clientWidth;
        const textWidth = span.scrollWidth;
        if (!containerWidth || !textWidth) {
            return;
        }
        if (textWidth <= containerWidth) {
            return;
        }

        const gap = 24;
        const exitDistance = textWidth + gap;
        const speed = 40;
        const pause = 3000;
        const outDuration = (exitDistance / speed) * 1000;
        const returnDistance = containerWidth + gap;
        const returnDuration = (returnDistance / speed) * 1000;
        const total = pause + outDuration + returnDuration + pause;

        const pauseOffset = pause / total;
        const outOffset = (pause + outDuration) / total;
        const jumpOffset = Math.min((pause + outDuration + 1) / total, 0.99);
        const returnOffset = (pause + outDuration + returnDuration) / total;

        const animation = span.animate(
            [
                { transform: "translateX(0)", offset: 0 },
                { transform: "translateX(0)", offset: pauseOffset },
                { transform: `translateX(-${exitDistance}px)`, offset: outOffset },
                { transform: `translateX(${containerWidth + gap}px)`, offset: jumpOffset },
                { transform: "translateX(0)", offset: returnOffset },
                { transform: "translateX(0)", offset: 1 }
            ],
            { duration: total, iterations: Infinity, easing: "linear" }
        );
        marqueeAnimations.set(label, animation);
    });
};

const setStatusUI = (value) => {
    const text = value || "";
    statusInputs.forEach((input) => {
        if (input.value !== text) {
            input.value = text;
        }
    });
    statusLabels.forEach((label) => {
        label.dataset.statusText = text;
        label.textContent = text;
    });
    updateStatusMarquee();
};

const updateUserDisplay = async () => {
    if (!api || (!userNameLabels.length && !userHandleLabels.length && !statusInputs.length && !statusLabels.length)) {
        return;
    }
    try {
        const user = await fetchAuthedUser();
        if (user) {
            const myName = user.display_name || user.username;
            const handleUsername = user.username || myName;
            const discriminator = user.discriminator || "0000";
            userNameLabels.forEach((label) => {
                label.textContent = myName;
            });
            userHandleLabels.forEach((label) => {
                label.textContent = `${handleUsername}#${discriminator}`;
            });
            lastStatusText = user.status_text || "";
            setStatusUI(lastStatusText);
            dmFocusItems.forEach((item) => {
                item.classList.toggle("is-active", item.getAttribute("data-dm-focus") === getDmFocus());
            });
        }
    } catch (error) {
        // Ignore if not authenticated.
    }
};

const updateDmScrollbars = () => {
    dmLists.forEach((list) => {
        if (!list.isConnected) {
            return;
        }
        list.classList.toggle("has-scrollbar", list.scrollHeight > list.clientHeight);
    });
};

const bindComposerSizing = (textarea) => {
    // Native sizing follows pane transitions and the field as it moves between caption slots.
    if (getComputedStyle(textarea).fieldSizing === "content") return;
    const resize = () => {
        textarea.style.height = "auto";
        textarea.style.overflowY = "hidden";
        if (!textarea.value || !textarea.clientWidth) return;
        textarea.style.height = textarea.scrollHeight + "px";
        textarea.style.overflowY = "auto";
    };
    let width;
    new ResizeObserver(([entry]) => {
        const next = entry.borderBoxSize[0].inlineSize;
        if (next !== width) {
            width = next;
            resize();
        }
    }).observe(textarea, { box: "border-box" });
    textarea.addEventListener("input", resize);
};

const copyToClipboard = async (text) => {
    if (!text) {
        return false;
    }
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch (error) {
        return false;
    }
    const temp = document.createElement("textarea");
    temp.value = text;
    temp.setAttribute("readonly", "");
    temp.style.position = "absolute";
    temp.style.left = "-9999px";
    document.body.appendChild(temp);
    temp.select();
    const success = document.execCommand("copy");
    document.body.removeChild(temp);
    return success;
};
window.omexiCopyToClipboard = copyToClipboard;

const rememberHandle = (handle) => {
    try {
        if (handle) {
            const { username, discriminator } = handle;
            localStorage.setItem(rememberedHandleKey, JSON.stringify({ username, discriminator }));
        } else {
            localStorage.removeItem(rememberedHandleKey);
        }
        localStorage.removeItem(rememberedUsernameKey);
        localStorage.removeItem(rememberedDiscriminatorKey);
    } catch {}
};

const normalizeRememberedHandle = (handle) => {
    if (typeof handle?.username !== "string" || !usernamePattern.test(handle.username)) {
        return null;
    }
    const discriminator = typeof handle.discriminator === "string" &&
        discriminatorPattern.test(handle.discriminator) ? handle.discriminator : "";
    return { username: handle.username, discriminator };
};

const getRememberedHandle = () => {
    try {
        let current = null;
        const saved = localStorage.getItem(rememberedHandleKey);
        if (saved) {
            try {
                current = normalizeRememberedHandle(JSON.parse(saved));
            } catch {
                // Older keys may still contain a usable handle.
            }
        }
        if (current?.discriminator) return current;

        const legacy = normalizeRememberedHandle({
            username: localStorage.getItem(rememberedUsernameKey),
            discriminator: localStorage.getItem(rememberedDiscriminatorKey)
        });
        if (!current || (legacy?.username === current.username && legacy.discriminator)) return legacy;
        return current;
    } catch {
        return null;
    }
};

window.omexiUpdateRememberedHandle = (previous, updated) => {
    const saved = getRememberedHandle();
    const next = normalizeRememberedHandle(updated);
    if (saved?.discriminator && next?.discriminator &&
        saved.username.toLowerCase() === previous.username.toLowerCase() &&
        saved.discriminator === previous.discriminator) {
        rememberHandle(next);
    }
};

if (tabs.length) {
    tabs.forEach((tab) => {
        tab.addEventListener("click", () => {
            const target = tab.getAttribute("data-panel");
            activateAuthPanel(target);
        });
    });
}

if (panels.length) {
    document.querySelectorAll("[data-panel]:not(.tab)").forEach((trigger) => {
        trigger.addEventListener("click", (event) => {
            const panelId = trigger.getAttribute("data-panel");
            const recoveryType = trigger.getAttribute("data-recovery");
            if (!panelId) {
                return;
            }
            if (trigger.tagName.toLowerCase() === "a" || trigger.classList.contains("switch")) {
                event.preventDefault();
            }
            if (recoveryType) {
                setRecoveryType(recoveryType);
                updateRecoveryCopy();
                activateRecoveryStep(recoveryType === "username" ? "request" : "request");
            }
            activateAuthPanel(panelId);
        });
    });
}

document.addEventListener("change", (event) => {
    const toggle = event.target.closest(revealToggleSelector);
    if (!toggle) {
        return;
    }
    const targetId = toggle.getAttribute("data-password-target");
    const form = toggle.closest("form");
    const passwordInput = targetId
        ? document.getElementById(targetId)
        : form
            ? form.querySelector("input[name=\"password\"]")
            : null;
    if (passwordInput) {
        passwordInput.type = toggle.checked ? "text" : "password";
    }
});

if (signInForm) {
    const handleInput = signInForm.querySelector("input[name=\"handle\"]");
    const discriminatorInput = signInForm.querySelector("input[name=\"discriminator\"]");
    const rememberInput = signInForm.querySelector("input[name=\"remember\"]");
    const passwordInput = signInForm.querySelector("input[name=\"password\"]");
    const revealInput = signInForm.querySelector(revealToggleSelector);
    const restoreSignInFields = () => {
        const handle = getRememberedHandle();
        handleInput.value = handle?.username || "";
        discriminatorInput.value = handle?.discriminator || "";
        rememberInput.checked = Boolean(handle);
        passwordInput.value = "";
        passwordInput.type = "password";
        revealInput.checked = false;
    };
    restoreSignInFields();
    window.addEventListener("pageshow", (event) => {
        if (event.persisted) restoreSignInFields();
    });
    bindShowPassword(signInForm);

    signInForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        clearFormErrors(signInForm);

        const handle = handleInput.value.trim();
        const discriminator = discriminatorInput.value.trim();
        const password = passwordInput.value;
        const remember = rememberInput.checked;

        let hasError = false;
        if (!handle) {
            setFieldError(handleInput, "signin-handle-error", "Username is required.");
            hasError = true;
        } else if (!usernamePattern.test(handle)) {
            setFieldError(
                handleInput,
                "signin-handle-error",
                "Use 3-20 chars, start with a letter/number, end with a letter/number/underscore."
            );
            hasError = true;
        }
        if (!discriminator) {
            setFieldError(discriminatorInput, "signin-discriminator-error", "Discriminator is required.");
            hasError = true;
        } else if (!discriminatorPattern.test(discriminator)) {
            setFieldError(discriminatorInput, "signin-discriminator-error", "Use exactly 4 digits.");
            hasError = true;
        }
        if (!password) {
            setFieldError(passwordInput, "signin-password-error", "Password is required.");
            hasError = true;
        }
        if (hasError) {
            return;
        }

        try {
            const { user } = await api.login({ username: handle, discriminator, password });
            storeActiveUser(user);
            rememberHandle(remember ? {
                username: user?.username ?? handle,
                discriminator: user?.discriminator ?? discriminator
            } : null);
            await fetchAuthedUser(4);
            window.location.href = "/home.html";
        } catch (error) {
            setError("signin-form-error", error.message || "Unable to sign in.");
        }
    });
}

if (signUpForm) {
    bindShowPassword(signUpForm);
    signUpForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        clearFormErrors(signUpForm);

        const usernameInput = signUpForm.querySelector("input[name=\"username\"]");
        const discriminatorInput = signUpForm.querySelector("input[name=\"discriminator\"]");
        const emailInput = signUpForm.querySelector("input[name=\"email\"]");
        const passwordInput = signUpForm.querySelector("input[name=\"password\"]");
        const termsInput = signUpForm.querySelector("#signup-terms");

        const username = usernameInput ? usernameInput.value.trim() : "";
        const discriminator = discriminatorInput ? discriminatorInput.value.trim() : "";
        const email = emailInput ? emailInput.value.trim() : "";
        const password = passwordInput ? passwordInput.value : "";

        let hasError = false;
        if (!username) {
            setFieldError(usernameInput, "signup-username-error", "Username is required.");
            hasError = true;
        } else if (!usernamePattern.test(username)) {
            setFieldError(
                usernameInput,
                "signup-username-error",
                "Use 3-20 chars, start with a letter/number, end with a letter/number/underscore."
            );
            hasError = true;
        }
        if (discriminator && !discriminatorPattern.test(discriminator)) {
            setFieldError(discriminatorInput, "signup-username-error", "Discriminator must be 4 digits when provided.");
            hasError = true;
        }
        if (!email) {
            setFieldError(emailInput, "signup-email-error", "Email is required.");
            hasError = true;
        } else if (!emailInput.checkValidity()) {
            setFieldError(emailInput, "signup-email-error", "Enter a valid email address.");
            hasError = true;
        }
        if (!password) {
            setFieldError(passwordInput, "signup-password-error", "Password is required.");
            hasError = true;
        }
        if (termsInput && !termsInput.checked) {
            setError("signup-terms-error", "Please accept the terms to continue.");
            hasError = true;
        }
        if (hasError) {
            return;
        }

        try {
            const result = await api.register({ username, discriminator, email: email.toLowerCase(), password });
            storeActiveUser(result?.user);
            await fetchAuthedUser(4);
            window.omexiLastTypedPassword = password;
            window.location.href = "/home.html";
        } catch (error) {
            const fields = error?.data?.fields;
            if (fields?.username) {
                setFieldError(usernameInput, "signup-username-error", error.message || "That username is unavailable.");
            }
            if (fields?.email) {
                setFieldError(emailInput, "signup-email-error", "That email already exists.");
            }
            if (!fields?.username && !fields?.email) {
                if (String(error.message).toLowerCase().includes("email")) {
                    setFieldError(emailInput, "signup-email-error", error.message);
                } else if (String(error.message).toLowerCase().includes("username") || String(error.message).toLowerCase().includes("discriminator")) {
                    setFieldError(usernameInput, "signup-username-error", error.message);
                } else {
                    setError("signup-form-error", error.message || "Unable to create account.");
                }
            }
        }
    });

    const termsInput = signUpForm.querySelector("#signup-terms");
    if (termsInput) {
        termsInput.addEventListener("change", () => {
            if (termsInput.checked) {
                setError("signup-terms-error", "");
            }
        });
    }
}

if (recoveryForm) {
    updateRecoveryCopy();
    activateRecoveryStep("request");

    const emailInput = recoveryForm.querySelector("input[name=\"recovery-email\"]");
    const codeInput = recoveryForm.querySelector("input[name=\"recovery-code\"]");
    const passwordInput = recoveryForm.querySelector("input[name=\"recovery-password\"]");

    recoveryForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        clearFormErrors(recoveryForm);
        updateRecoveryCopy();

        if (!emailInput || !emailInput.value.trim()) {
            setFieldError(emailInput, "recovery-email-error", "Email is required.");
            return;
        }
        if (!emailInput.checkValidity()) {
            setFieldError(emailInput, "recovery-email-error", "Enter a valid email address.");
            return;
        }

        const type = getRecoveryType();
        try {
            if (type === "username") {
                await api.forgotUsername({ email: emailInput.value.trim() });
                activateRecoveryStep("result");
                return;
            }
            await api.forgotPassword({ emailOrUsername: emailInput.value.trim() });
            activateRecoveryStep("verify");
        } catch (error) {
            setError("recovery-form-error", error.message || "Unable to start recovery.");
        }
    });

    if (recoveryVerifyButton) {
        recoveryVerifyButton.addEventListener("click", async () => {
            clearFormErrors(recoveryForm);
            const code = codeInput ? codeInput.value.trim() : "";
            const newPassword = passwordInput ? passwordInput.value : "";

            if (!code) {
                setFieldError(codeInput, "recovery-code-error", "Enter your verification code.");
                return;
            }
            if (!newPassword) {
                setFieldError(passwordInput, "recovery-password-error", "Enter a new password.");
                return;
            }

            try {
                await api.verifyReset({
                    emailOrUsername: emailInput.value.trim(),
                    otp: code,
                    newPassword
                });
                window.omexiLastTypedPassword = newPassword;
                activateRecoveryStep("result");
            } catch (error) {
                setError("recovery-verify-error", error.message || "Unable to verify code.");
            }
        });
    }
}

if (signOutLink && api) {
    signOutLink.addEventListener("click", async (event) => {
        event.preventDefault();
        const departingUser = getStoredActiveUser();
        try {
            await api.logout();
        } catch (error) {
            if (error?.status !== 401) {
                window.dispatchEvent(new CustomEvent("omexi:toast", { detail: {
                    message: "Couldn't sign out. Reconnect and try again.",
                    variant: "error"
                } }));
                return;
            }
        }
        await clearAuthClientState(departingUser);
        window.omexiLastTypedPassword = null;
        window.location.href = "/login.html";
    });
}

stats.forEach((stat) => {
    const triggerCopy = async () => {
        const text = stat.getAttribute("data-copy") || stat.innerText.trim();
        const success = await copyToClipboard(text);
        if (success) {
            stat.classList.add("is-copied");
            setTimeout(() => stat.classList.remove("is-copied"), 1200);
        }
    };

    stat.addEventListener("click", triggerCopy);
    stat.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            triggerCopy();
        }
    });
});

if (dmFocusItems.length) {
    const applyDmFocus = (value) => {
        dmFocusItems.forEach((item) => {
            item.classList.toggle("is-active", item.getAttribute("data-dm-focus") === value);
        });
    };

    const savedFocus = getDmFocus();
    if (savedFocus) {
        applyDmFocus(savedFocus);
    }

    dmFocusItems.forEach((item) => {
        item.addEventListener("click", () => {
            const value = item.getAttribute("data-dm-focus");
            if (value) {
                setDmFocus(value);
                applyDmFocus(value);
            }
        });
    });
}

if (dmHomeButton) {
    dmHomeButton.addEventListener("click", () => {
        setActiveView("home");
    });
}

if (viewTriggers.length && views.length) {
    const viewMap = new Map();
    let currentView = null;

    views.forEach((view) => {
        const name = view.getAttribute("data-view");
        if (!name) {
            return;
        }
        viewMap.set(name, view);
        if (view.classList.contains("is-active")) {
            currentView = view;
        }
    });

    const setView = (target) => {
        const nextView = viewMap.get(target);
        if (!nextView || !viewContainer) {
            return;
        }
        const previousView = currentView;
        if (previousView !== nextView) {
            window.dispatchEvent(new CustomEvent("omexi:view-changing", { detail: { previousView: previousView?.dataset.view } }));
        }
        viewMap.forEach((view) => {
            view.classList.toggle("is-active", view === nextView);
        });
        currentView = nextView;
        if (target !== "server") setActiveView(target);
        updateDmScrollbars();
        if (previousView !== nextView) {
            window.dispatchEvent(new CustomEvent("omexi:view-changed", { detail: { view: target } }));
        }
    };

    viewTriggers.forEach((trigger) => {
        trigger.addEventListener("click", (event) => {
            if (trigger.tagName.toLowerCase() === "a") {
                event.preventDefault();
            }
            const target = trigger.getAttribute("data-view-target");
            if (target) {
                setView(target);
            }
        });
    });

    window.addEventListener("resize", updateDmScrollbars);
    window.addEventListener("omexi:navigate", (event) => setView(event.detail?.view));

    const initialView = new URLSearchParams(window.location.search).get("view") || getActiveView();
    if (initialView) {
        setView(initialView === "server" ? "home" : initialView);
    }
}

updateUserDisplay();
updateDmScrollbars();
document.querySelectorAll(".dm-input textarea:not([data-chat-code-input])").forEach(bindComposerSizing);
window.addEventListener("resize", updateStatusMarquee);

    if (api && statusInputs.length) {
        statusInputs.forEach((input) => {
            input.addEventListener("input", () => {
                const raw = input.value || "";
                clearTimeout(statusUpdateTimer);
                statusUpdateTimer = setTimeout(async () => {
                    const trimmed = raw.trim().slice(0, 80);
                    if (trimmed === lastStatusText) {
                        return;
                    }
                    try {
                        const result = await api.updateStatus({ status_text: trimmed });
                        lastStatusText = result.status_text || "";
                        setStatusUI(lastStatusText);
                    } catch (error) {
                        return;
                    }
                }, 500);
            });
        });
    }
const requireAuthForApp = async () => {
    if (!viewContainer) {
        return;
    }
    const previousUser = getStoredActiveUser();
    try {
        const user = await fetchAuthedUser(4);
        if (user?.id) {
            document.body.removeAttribute("data-auth-pending");
            return;
        }
    } catch (error) {
        if (error?.status === 401) await clearAuthClientState(previousUser);
    }
    window.location.replace("/login.html");
};

const redirectIfAuthed = async () => {
    const api = window.omexiApi;
    if (!api || viewContainer || (!signInForm && !signUpForm)) {
        return;
    }
    try {
        await fetchAuthedUser(2);
        window.location.href = "/home.html";
    } catch (error) {
        return;
    }
};

requireAuthForApp();
redirectIfAuthed();
})();
