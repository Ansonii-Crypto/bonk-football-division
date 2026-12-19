(() => {
    "use strict";

    const storageKey = "omexi_settings_layout";
    const options = document.querySelector("[data-settings-layout-options]");
    if (!options) return;

    function applyLayout(layout) {
        const fullscreen = layout === "fullscreen";
        document.documentElement.toggleAttribute("data-settings-fullscreen", fullscreen);
        options.querySelector(fullscreen ? '[value="fullscreen"]' : '[value="floating"]').checked = true;
    }

    function restoreLayout() {
        try {
            applyLayout(localStorage.getItem(storageKey));
        } catch {
            applyLayout("floating");
        }
    }

    options.addEventListener("change", ({ target }) => {
        if (!target.checked) return;
        applyLayout(target.value);
        try {
            localStorage.setItem(storageKey, target.value);
        } catch {}
    });
    window.addEventListener("storage", ({ key }) => {
        if (key === storageKey || key === null) restoreLayout();
    });
    restoreLayout();
})();
