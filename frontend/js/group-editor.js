/* Group settings presentation. Layout data and persistence stay in the app. */
(() => {
    "use strict";

    const icons = {
        close: '<path d="M6 6L18 18M18 6L6 18"/>',
        up: '<path d="m6 14 6-6 6 6"/>',
        down: '<path d="m6 10 6 6 6-6"/>',
        eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
        eyeOff: '<path d="m3 3 18 18M10.5 5.1 12 5c6.5 0 10 7 10 7a19 19 0 0 1-3.1 3.9M6.2 6.2A21.4 21.4 0 0 0 2 12s3.5 7 10 7a11 11 0 0 0 5.7-1.7"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
        lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
        unlock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 7.5-2"/>',
        undo: '<path d="M3 10h10a7 7 0 0 1 0 14M3 10l5-5M3 10l5 5" transform="translate(0 -3)"/>',
        redo: '<path d="M21 10H11a7 7 0 0 0 0 14M21 10l-5-5M21 10l-5 5" transform="translate(0 -3)"/>',
        image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.5"/><path d="m4 18 5-5 3 3 4-5 5 6"/>',
        text: '<path d="M4 5h16M12 5v15M8 20h8"/>',
        shape: '<rect x="4" y="5" width="16" height="14" rx="4"/>',
        lines: '<path d="M4 6h16M4 12h16M4 18h10"/>'
    };
    const svg = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.shape}</svg>`;
    const make = (tag, className, text) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text) node.textContent = text;
        return node;
    };
    const iconButton = (label, icon) => {
        const button = make("button", "group-editor-icon-button");
        button.type = "button";
        button.title = label;
        button.setAttribute("aria-label", label);
        button.innerHTML = svg(icon);
        return button;
    };
    const disclosure = (title, open = false) => {
        const node = make("details", "group-editor-disclosure");
        node.open = open;
        node.append(make("summary", "", title));
        return node;
    };

    let chatBackground;

    function mountSettings() {
        const modal = document.querySelector("[data-group-settings-modal]");
        const card = modal?.querySelector(".group-settings-card");
        if (!card || modal.classList.contains("group-settings-redesigned")) return;
        modal.classList.add("group-settings-redesigned");
        const nav = card.querySelector(".group-settings-tabs");
        const content = card.querySelector(".group-settings-content");
        const overview = content?.querySelector('[data-group-settings-panel="overview"]');
        if (!nav || !content || !overview) return;

        const heading = make("h2", "", "Group settings");
        heading.id = "group-settings-heading";
        const close = iconButton("Close group settings", "close");
        close.setAttribute("data-group-settings-dismiss", "");
        const header = make("header", "group-settings-heading");
        header.append(heading, close);
        card.prepend(header);
        card.removeAttribute("aria-label");
        card.setAttribute("aria-labelledby", heading.id);

        const hero = make("header", "group-settings-hero");
        const banner = make("div", "group-settings-hero-banner");
        banner.setAttribute("aria-hidden", "true");
        const identity = make("div", "group-settings-hero-identity");
        const icon = make("span", "group-settings-hero-icon");
        icon.setAttribute("aria-hidden", "true");
        const name = make("h3", "group-settings-hero-name");
        identity.append(icon, name);
        hero.append(banner, identity);
        overview.prepend(hero);

        nav.replaceChildren();
        nav.setAttribute("aria-label", "Group settings sections");
        for (const [key, label] of [["overview", "Details"], ["appearance", "Appearance"]]) {
            const button = make("button", `group-settings-tab${key === "overview" ? " is-active" : ""}`, label);
            button.type = "button";
            button.dataset.groupSettingsTab = key;
            button.setAttribute("role", "tab");
            button.setAttribute("aria-selected", String(key === "overview"));
            button.id = `group-settings-tab-${key}`;
            button.setAttribute("aria-controls", `group-settings-panel-${key}`);
            nav.append(button);
        }
        content.querySelectorAll('[data-group-settings-panel="roles"], [data-group-settings-panel="privacy"]').forEach((panel) => panel.remove());
        const appearance = make("div", "group-settings-panel");
        appearance.dataset.groupSettingsPanel = "appearance";
        content.append(appearance);
        for (const panel of [overview, appearance]) {
            const key = panel.dataset.groupSettingsPanel;
            panel.id = `group-settings-panel-${key}`;
            panel.setAttribute("role", "tabpanel");
            panel.setAttribute("aria-labelledby", `group-settings-tab-${key}`);
        }

        const preview = overview.querySelector(".group-settings-preview");
        const rows = [...overview.querySelectorAll(".group-settings-row")];
        const detailsGrid = overview.querySelector(".group-settings-overview-grid");
        const mediaGrid = make("div", "group-settings-media-grid");
        const imageControls = preview?.querySelector(".group-preview-images");
        for (const kind of ["banner", "icon"]) {
            const action = overview.querySelector(`[data-group-media-open="${kind}"]`);
            const row = rows.find((entry) => entry.contains(action));
            const thumbnail = imageControls?.querySelector(`[data-group-preview-thumb-${kind}]`);
            if (!row || !thumbnail) continue;
            const remove = thumbnail.querySelector(".group-preview-remove");
            thumbnail.classList.add("group-details-media-preview");
            const actions = make("div", "group-details-media-actions");
            actions.append(action);
            if (remove) actions.append(remove);
            row.append(thumbnail, actions);
            mediaGrid.append(row);
        }
        imageControls?.remove();
        if (detailsGrid) detailsGrid.classList.add("group-settings-details-grid");
        const cardSection = make("section", "group-details-card-section");
        cardSection.append(make("h3", "group-editor-section-title", "Group card"));
        if (preview) {
            const previewLabel = preview.querySelector(":scope > .group-settings-label-title");
            if (previewLabel) previewLabel.textContent = "Live card preview";
            const button = preview.querySelector("[data-group-layout-open]");
            if (button) button.textContent = "Edit card layout";
            cardSection.append(preview);
        }
        cardSection.append(mediaGrid);
        overview.append(cardSection);
        appearance.append(
            make("h3", "group-editor-section-title", "Chat history background"),
            make("p", "group-editor-section-copy", "Choose a background behind the group’s messages.")
        );
        chatBackground = window.omexiGroupChatBackground.mount(appearance);
    }

    let adapter = null;
    let layerList = null;
    let inspectorEmpty = null;
    let changeStatus = null;
    let undoButton = null;
    let redoButton = null;
    let layerCount = null;
    const rows = new Map();

    function mountLayout() {
        const modal = document.querySelector("[data-group-layout-modal]");
        const card = modal?.querySelector(".group-layout-card");
        const body = card?.querySelector(".group-layout-body");
        const stage = body?.querySelector(".group-layout-stage");
        const props = modal?.querySelector("[data-group-layout-props-panel]");
        if (!card || !body || !stage || !props || modal.classList.contains("group-editor-mounted")) return;
        modal.classList.add("group-editor-mounted");

        const header = card.querySelector(".group-layout-header");
        const title = header?.querySelector(".group-layout-title");
        if (title) {
            const titleBlock = make("div", "group-editor-title-block");
            title.textContent = "Card appearance";
            titleBlock.append(make("p", "group-editor-eyebrow", "DESIGN YOUR GROUP"), title);
            header.prepend(titleBlock);
        }
        const actions = header?.querySelector(".group-layout-actions");
        if (actions) {
            undoButton = iconButton("Undo layout change", "undo");
            undoButton.dataset.groupEditorUndo = "";
            undoButton.disabled = true;
            redoButton = iconButton("Redo layout change", "redo");
            redoButton.dataset.groupEditorRedo = "";
            redoButton.disabled = true;
            undoButton.addEventListener("click", () => { adapter?.undo?.(); sync(); });
            redoButton.addEventListener("click", () => { adapter?.redo?.(); sync(); });
            const history = make("div", "group-editor-history");
            history.append(undoButton, redoButton);
            actions.prepend(history);
            const reset = actions.querySelector("[data-group-layout-reset]");
            if (reset) reset.textContent = "Reset layout";
            const save = actions.querySelector("[data-group-layout-apply]");
            if (save) save.textContent = "Save changes";
            const cancel = make("button", "group-editor-cancel", "Cancel");
            cancel.type = "button";
            cancel.dataset.groupLayoutDismiss = "";
            actions.insertBefore(cancel, save);
        }

        const sidebar = make("aside", "group-editor-sidebar");
        const sidebarHeader = make("div", "group-editor-sidebar-heading");
        layerCount = make("span", "group-editor-layer-count");
        const sidebarTitle = make("h3", "", "Layers");
        sidebarHeader.append(sidebarTitle, layerCount);
        layerList = make("ul", "group-editor-layers");
        layerList.dataset.groupEditorLayers = "";
        layerList.setAttribute("aria-label", "Card layers, front to back");
        sidebar.append(sidebarHeader, make("p", "group-editor-sidebar-copy", "Front to back"), layerList,
            make("p", "group-editor-sidebar-help", "Select a layer to edit it. Hide or lock layers to keep them out of the way."));
        const workspace = make("section", "group-editor-workspace");
        workspace.setAttribute("aria-label", "Live card preview");
        const workspaceLabel = make("div", "group-editor-workspace-label");
        changeStatus = make("span", "group-editor-change-status", "No unsaved changes");
        changeStatus.dataset.groupEditorStatus = "";
        changeStatus.setAttribute("role", "status");
        workspaceLabel.append(make("span", "", "LIVE PREVIEW"), changeStatus);
        const artboard = make("div", "group-editor-artboard");
        artboard.append(stage);
        workspace.append(workspaceLabel, artboard,
            make("p", "group-editor-canvas-help", "Drag to move in studs. The card crops anything beyond its edges. Use the handles to resize."));
        const canvas = stage.querySelector("[data-group-layout-canvas]");
        if (canvas) {
            const artwork = make("div", "group-layout-artwork group-artwork-surface");
            artwork.dataset.groupLayoutArt = "";
            artwork.append(...canvas.querySelectorAll("[data-layout-item]"));
            canvas.prepend(artwork);
        }

        const inspector = make("aside", "group-editor-inspector");
        inspector.setAttribute("aria-label", "Layer properties and card styling");
        inspector.append(make("h3", "group-editor-inspector-heading", "Properties"));
        inspectorEmpty = make("p", "group-editor-inspector-empty", "Choose a layer from the list or preview to edit its position and appearance.");
        inspectorEmpty.dataset.groupEditorEmpty = "";
        inspector.append(inspectorEmpty, props);
        const propsTitle = props.querySelector(".group-layout-props-title");
        if (propsTitle) propsTitle.textContent = "Selected layer";
        for (const section of [...props.querySelectorAll(":scope > .group-layout-props-section")]) {
            const heading = section.querySelector(":scope > .group-layout-props-section-title");
            let label = heading?.textContent?.trim() || "Appearance";
            if (label.startsWith("Position")) label = "Position & size";
            const details = disclosure(label, label === "Position & size");
            heading?.remove();
            section.before(details);
            details.append(section);
        }
        for (const [selector, label] of [["[data-group-layout-props-w]", "Width"], ["[data-group-layout-props-h]", "Height"]]) {
            const fieldLabel = props.querySelector(selector)?.parentElement?.querySelector("span");
            if (fieldLabel) fieldLabel.textContent = label;
        }
        const controls = body.querySelector(".group-layout-controls");
        if (controls) {
            const background = disclosure("Card background");
            const backgroundBody = make("div", "group-editor-disclosure-body");
            const hover = controls.querySelector(".group-layout-hover-shadow-controls");
            const visibility = controls.querySelector(".group-layout-visibility");
            if (visibility) visibility.hidden = true;
            for (const child of [...controls.children]) {
                if (child !== hover && child !== visibility) backgroundBody.append(child);
            }
            background.append(backgroundBody);
            controls.prepend(background);
            if (hover) {
                const hoverDetails = disclosure("Hover effect");
                hover.querySelector(".group-layout-props-section-title")?.remove();
                hoverDetails.append(hover);
                controls.append(hoverDetails);
            }
            inspector.append(controls);
        }
        // Color values stay visible; less-used format switches are available on demand.
        inspector.querySelectorAll(".group-layout-color-modes, .group-layout-props-color-modes:not(.group-layout-props-paint-modes)").forEach((modes) => {
            const details = disclosure("Color format");
            details.classList.add("group-editor-color-format");
            modes.before(details);
            details.append(modes);
        });
        body.replaceChildren(sidebar, workspace, inspector);
    }

    function createLayerRow(layer) {
        const row = make("li", "group-editor-layer");
        row.dataset.groupLayer = layer.key;
        const select = make("button", "group-editor-layer-select");
        select.type = "button";
        select.dataset.groupLayerSelect = layer.key;
        const glyph = make("span", "group-editor-layer-glyph");
        glyph.innerHTML = svg(["banner", "icon"].includes(layer.key) ? "image" : layer.key === "description" ? "lines" : layer.key === "invite" ? "shape" : "text");
        select.append(glyph, make("span", "group-editor-layer-name", layer.label));
        select.addEventListener("click", () => { adapter?.select?.(layer.key); sync(); });
        const visibility = iconButton(`Hide ${layer.label}`, "eye");
        visibility.dataset.groupLayerVisibility = layer.key;
        visibility.addEventListener("click", () => { adapter?.toggleVisibility?.(layer.key); sync(); });
        const lock = iconButton(`Lock ${layer.label}`, "unlock");
        lock.dataset.groupLayerLock = layer.key;
        lock.addEventListener("click", () => { adapter?.toggleLock?.(layer.key); sync(); });
        const moves = make("div", "group-editor-layer-moves");
        for (const [direction, delta, icon] of [["up", 1, "up"], ["down", -1, "down"]]) {
            const move = iconButton(`Move ${layer.label} ${direction === "up" ? "forward" : "backward"}`, icon);
            move.dataset.groupLayerMove = layer.key;
            move.dataset.direction = direction;
            move.addEventListener("click", () => { adapter?.move?.(layer.key, delta); sync(); });
            moves.append(move);
        }
        row.append(select, visibility, lock, moves);
        return row;
    }

    function sync() {
        if (!adapter || !layerList) return;
        const state = adapter.getState?.();
        if (!state) return;
        const layers = Array.isArray(state.layers) ? state.layers : [];
        const keys = layers.map((layer) => layer.key);
        const currentOrder = [...layerList.children].map((row) => row.dataset.groupLayer);
        const orderChanged = currentOrder.join("|") !== keys.join("|");
        const focused = document.activeElement;
        for (const [index, layer] of layers.entries()) {
            let row = rows.get(layer.key);
            if (!row) { row = createLayerRow(layer); rows.set(layer.key, row); }
            if (orderChanged) layerList.append(row);
            const selected = state.selectedKey === layer.key;
            row.classList.toggle("is-selected", selected);
            row.classList.toggle("is-hidden", layer.visible === false);
            row.classList.toggle("is-locked", Boolean(layer.locked));
            const select = row.querySelector("[data-group-layer-select]");
            select.setAttribute("aria-pressed", String(selected));
            select.querySelector(".group-editor-layer-name").textContent = layer.label;
            const visibility = row.querySelector("[data-group-layer-visibility]");
            visibility.title = `${layer.visible === false ? "Show" : "Hide"} ${layer.label}`;
            visibility.setAttribute("aria-label", visibility.title);
            visibility.setAttribute("aria-pressed", String(layer.visible === false));
            const visibilityIcon = layer.visible === false ? "eyeOff" : "eye";
            if (visibility.dataset.icon !== visibilityIcon) { visibility.innerHTML = svg(visibilityIcon); visibility.dataset.icon = visibilityIcon; }
            const lock = row.querySelector("[data-group-layer-lock]");
            lock.title = `${layer.locked ? "Unlock" : "Lock"} ${layer.label}`;
            lock.setAttribute("aria-label", lock.title);
            lock.setAttribute("aria-pressed", String(Boolean(layer.locked)));
            const lockIcon = layer.locked ? "lock" : "unlock";
            if (lock.dataset.icon !== lockIcon) { lock.innerHTML = svg(lockIcon); lock.dataset.icon = lockIcon; }
            row.querySelector('[data-direction="up"]').disabled = index === 0;
            row.querySelector('[data-direction="down"]').disabled = index === layers.length - 1;
        }
        for (const [key, row] of rows) if (!keys.includes(key)) { row.remove(); rows.delete(key); }
        if (orderChanged && focused instanceof HTMLElement && focused.isConnected && layerList.contains(focused)) focused.focus({ preventScroll: true });
        if (layerCount) layerCount.textContent = String(layers.length);
        if (inspectorEmpty) {
            const selectedLayer = layers.find((layer) => layer.key === state.selectedKey);
            inspectorEmpty.hidden = Boolean(selectedLayer && selectedLayer.visible !== false && !selectedLayer.locked);
            inspectorEmpty.textContent = selectedLayer?.visible === false
                ? "This layer is hidden. Show it from the layer list to edit its appearance."
                : selectedLayer?.locked
                    ? "This layer is locked. Unlock it from the layer list to make changes."
                    : "Choose a layer from the list or preview to edit its position and appearance.";
        }
        if (changeStatus) {
            const statusText = state.dirty ? "Unsaved changes" : "No unsaved changes";
            if (changeStatus.textContent !== statusText) changeStatus.textContent = statusText;
            changeStatus.classList.toggle("is-dirty", Boolean(state.dirty));
        }
        if (undoButton) undoButton.disabled = !state.canUndo;
        if (redoButton) redoButton.disabled = !state.canRedo;
    }

    mountSettings();
    mountLayout();
    window.omexiGroupEditor = Object.freeze({
        connect(nextAdapter) { adapter = nextAdapter; sync(); },
        connectChatBackground(onChange) { chatBackground?.connect(onChange); },
        loadChatBackground(value) { chatBackground?.load(value); },
        getChatBackgroundChanges() { return chatBackground?.getChanges(); },
        setChatBackgroundLocked(locked) { chatBackground?.setLocked(locked); },
        sync
    });
})();
