"use strict";

(() => {
    const bridge = window.omexiDesktop;
    const screen = document.getElementById("connection-screen");
    const form = document.getElementById("connection-form");
    const input = document.getElementById("server-url");
    const connectButton = document.getElementById("connect-button");
    const connectLabel = document.getElementById("connect-label");
    const spinner = document.querySelector(".button-spinner");
    const arrow = document.querySelector(".button-arrow");
    const error = document.getElementById("connection-error");
    const status = document.querySelector(".connection-status");
    const statusLabel = document.getElementById("status-label");
    const cardStatus = document.getElementById("card-status");
    const heading = document.getElementById("connection-heading");
    const description = document.getElementById("connection-description");
    const announcement = document.getElementById("connection-announcement");
    let currentState = null;

    const setError = (message) => {
        error.textContent = message || "";
        error.hidden = !message;
        input.setAttribute("aria-invalid", message ? "true" : "false");
    };

    const setBusy = (busy) => {
        connectButton.disabled = busy;
        form.setAttribute("aria-busy", String(busy));
        connectLabel.textContent = busy ? "Connecting…" : "Connect to Omexi";
        spinner.hidden = !busy;
        arrow.hidden = busy;
    };

    const render = (state) => {
        if (!state || typeof state !== "object") return;
        const previousStatus = currentState?.status;
        currentState = state;
        const connected = state.status === "connected";
        const connecting = state.status === "connecting";
        const settings = state.status === "settings";
        document.getElementById("connection-button").textContent = settings ? "Connection settings" : "Connection";
        screen.hidden = connected;
        status.dataset.status = state.status;
        const label = connected ? "Connected" : connecting ? "Connecting…" : settings ? "Connection settings" : "Disconnected";
        statusLabel.textContent = label;
        if (state.url && (document.activeElement !== input || previousStatus === "connecting")) {
            input.value = state.url;
        }
        if (state.version) document.getElementById("version-label").textContent = `Version ${state.version}`;
        cardStatus.textContent = connecting ? "Finding your server" : state.error ? "Let’s reconnect" : "Ready when you are";
        heading.textContent = settings ? "Your connection" : state.error ? "Can’t reach Omexi" : "Open your Omexi";
        description.textContent = settings
            ? "Choose the Omexi server you want to connect to."
            : connecting
                ? "We’re connecting to your Omexi server."
                : "Connect to your server to pick up where you left off.";
        setBusy(connecting);
        setError(state.error);
        announcement.textContent = state.error || label;
        if ((settings || state.status === "disconnected") && previousStatus !== state.status) {
            input.focus();
        }
    };

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const url = input.value.trim();
        if (!url) {
            setError("Enter your Omexi server address.");
            input.focus();
            return;
        }
        setError("");
        setBusy(true);
        try {
            const result = await bridge.connect(url);
            if (result && result.ok === false) {
                setError(result.error || "Could not connect. Check the server address and try again.");
                setBusy(false);
            }
        } catch {
            setError("Could not connect. Check the server address and try again.");
            setBusy(false);
        }
    });

    document.getElementById("connection-button").addEventListener("click", async () => {
        try {
            await bridge.openConnection();
        } catch {
            screen.hidden = false;
            setBusy(false);
            setError("Could not open connection settings. Please restart Omexi.");
        }
    });

    if (!bridge) {
        setError("The desktop connection is unavailable. Please restart Omexi.");
        connectButton.disabled = true;
        return;
    }

    const unsubscribe = bridge.onState(render);
    window.addEventListener("pagehide", () => unsubscribe?.(), { once: true });
    bridge.getState().then(render).catch(() => {
        setError("Could not load connection settings. Please restart Omexi.");
    });
})();
