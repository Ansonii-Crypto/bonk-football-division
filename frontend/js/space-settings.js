// One settings surface per group or server. A tab may share a live editor
// with other tabs, so switching sections never has to rebuild the draft.
(() => {
    "use strict";

    function mount(root, { scope, panelFor, onSelect, busy, dismiss }) {
        const nav = root.querySelector(".group-settings-tabs");
        const header = root.querySelector(".group-settings-heading");
        const tabs = new Map([...nav.children].map(button => [button.dataset[scope + "SettingsTab"], button]));
        const panels = new Set();
        const prompt = document.createElement("div");
        prompt.className = "settings-close-prompt";
        prompt.hidden = true;
        prompt.innerHTML = `
            <strong role="alert">Discard unsaved changes?</strong>
            <div class="group-settings-toolbar-actions">
                <button type="button" data-settings-keep>Keep editing</button>
                <button type="button" data-settings-quit>Discard &amp; close</button>
            </div>`;
        header.append(prompt);
        const keep = prompt.querySelector("[data-settings-keep]");
        const close = header.querySelector(":scope > button");

        function clearPrompt() {
            if (prompt.hidden) return;
            const focused = prompt.contains(document.activeElement);
            prompt.hidden = true;
            if (focused) close.focus({ preventScroll: true });
        }

        keep.addEventListener("click", clearPrompt);
        prompt.querySelector("[data-settings-quit]").addEventListener("click", () => {
            if (!busy()) dismiss();
        });

        function requestClose() {
            if (busy()) return;
            if (!prompt.hidden) return clearPrompt();
            if (!nav.querySelector("[data-unsaved]")) return dismiss();
            prompt.hidden = false;
            keep.focus({ preventScroll: true });
        }

        function mark(id, dirty) {
            const tab = tabs.get(id);
            tab.toggleAttribute("data-unsaved", !!dirty);
            if (dirty) tab.setAttribute("aria-description", "Unsaved changes");
            else tab.removeAttribute("aria-description");
            if (!nav.querySelector("[data-unsaved]")) clearPrompt();
        }

        function select(id, target) {
            const active = tabs.get(id);
            if (!active || active.hidden || busy()) return;
            clearPrompt();
            const visible = panelFor(id);
            for (const tab of tabs.values()) {
                const selected = tab === active;
                tab.classList.toggle("is-active", selected);
                tab.setAttribute("aria-selected", String(selected));
                tab.tabIndex = selected ? 0 : -1;
            }
            for (const panel of panels) {
                panel.hidden = panel !== visible;
                panel.classList.toggle("is-active", panel === visible);
            }
            visible.setAttribute("aria-labelledby", active.id);
            onSelect(id, target);
        }

        for (const [id, tab] of tabs) {
            const panel = panelFor(id);
            panels.add(panel);
            tab.id = `${scope}-settings-tab-${id}`;
            panel.id ||= `${scope}-settings-panel-${id}`;
            tab.setAttribute("role", "tab");
            tab.setAttribute("aria-controls", panel.id);
            panel.setAttribute("role", "tabpanel");
            tab.addEventListener("click", () => select(id));
            tab.addEventListener("keydown", event => {
                if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                if (busy()) return;
                const list = [...tabs.keys()].filter(key => !tabs.get(key).hidden);
                const step = ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 1;
                const index = event.key === "Home" ? 0 : event.key === "End" ? list.length - 1
                    : (list.indexOf(id) + step + list.length) % list.length;
                select(list[index]);
                tabs.get(list[index]).focus();
            });
        }

        function reset() {
            prompt.hidden = true;
            for (const id of tabs.keys()) mark(id, false);
        }

        function showTabs(ids) {
            for (const [id, tab] of tabs) tab.hidden = !ids.includes(id);
            nav.hidden = ids.length === 1;
            nav.closest(".group-settings-card").classList.toggle("settings-single", nav.hidden);
        }

        close.addEventListener("click", requestClose);
        return { select, mark, requestClose, showTabs, reset };
    }

    window.omexiSpaceSettings = Object.freeze({ mount });
})();
