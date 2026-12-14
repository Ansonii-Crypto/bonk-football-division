const securityApi = window.omexiApi;

const reauthForm = document.getElementById("reauth-form");
const changeForm = document.getElementById("change-password-form");
const logoutOthersButton = document.getElementById("logout-others");
const revealButton = document.getElementById("reveal-password");
const revealOutput = document.getElementById("revealed-password");

let reauthedUntil = 0;
let lastActivity = Date.now();
let revealTimeout = null;

const setError = (id, message) => {
    const el = document.getElementById(id);
    if (!el) {
        return;
    }
    el.textContent = message;
    el.classList.toggle("is-visible", Boolean(message));
};

const clearErrors = () => {
    document.querySelectorAll(".error").forEach((el) => {
        el.textContent = "";
        el.classList.remove("is-visible");
    });
};

const setLastActivity = () => {
    lastActivity = Date.now();
};

const isReauthed = () => Date.now() < reauthedUntil;

const ensureReauth = () => {
    if (isReauthed()) {
        return true;
    }
    setError("reauth-error", "Reauthenticate to continue.");
    return false;
};

const showTemporaryPassword = (value) => {
    if (!revealOutput) {
        return;
    }
    revealOutput.textContent = value;
    if (revealTimeout) {
        clearTimeout(revealTimeout);
    }
    revealTimeout = setTimeout(() => {
        revealOutput.textContent = "";
    }, 10000);
};

const clearPasswordOnInactivity = () => {
    if (Date.now() - lastActivity > 5 * 60 * 1000) {
        window.omexiLastTypedPassword = null;
        if (revealOutput) {
            revealOutput.textContent = "";
        }
    }
};

window.addEventListener("mousemove", setLastActivity);
window.addEventListener("keydown", setLastActivity);
setInterval(clearPasswordOnInactivity, 30000);

if (reauthForm) {
    reauthForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        clearErrors();
        const input = reauthForm.querySelector("input[name=\"current-password\"]");
        const password = input ? input.value : "";
        if (!password) {
            setError("reauth-error", "Enter your current password.");
            return;
        }
        try {
            await securityApi.reauth({ password });
            reauthedUntil = Date.now() + 5 * 60 * 1000;
            setError("reauth-error", "Reauthenticated.");
        } catch (error) {
            setError("reauth-error", error.message || "Reauthentication failed.");
        }
    });
}

if (changeForm) {
    changeForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        clearErrors();
        if (!ensureReauth()) {
            return;
        }
        const input = changeForm.querySelector("input[name=\"new-password\"]");
        const newPassword = input ? input.value : "";
        if (!newPassword) {
            setError("change-password-error", "Enter a new password.");
            return;
        }
        try {
            await securityApi.changePassword({ newPassword });
            window.omexiLastTypedPassword = newPassword;
            setError("change-password-error", "Password updated.");
        } catch (error) {
            setError("change-password-error", error.message || "Password update failed.");
        }
    });
}

if (logoutOthersButton) {
    logoutOthersButton.addEventListener("click", async () => {
        clearErrors();
        if (!ensureReauth()) {
            return;
        }
        try {
            await securityApi.logoutOthers();
            setError("change-password-error", "Logged out other devices.");
        } catch (error) {
            setError("change-password-error", error.message || "Unable to log out other devices.");
        }
    });
}

if (revealButton) {
    revealButton.addEventListener("click", async () => {
        clearErrors();
        if (!ensureReauth()) {
            return;
        }
        const lastTyped = window.omexiLastTypedPassword;
        if (!lastTyped) {
            showTemporaryPassword("No password stored in this session.");
            return;
        }
        showTemporaryPassword(lastTyped);
    });
}
