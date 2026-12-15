(() => {
    "use strict";

    const format = window.omexiRuleFormat;
    const layout = window.omexiRuleLayout;
    const geometry = window.omexiRuleCanvas;
    const icon = path => `<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
    const tool = (attr, label, path) => `<button type="button" ${attr} title="${label}" aria-label="${label}">${icon(path)}</button>`;
    const { columns, minWidth, maxRows } = layout;
    const emptyText = () => ({ type: "text", text: "", width: columns / 2, align: "left", grid: columns });
    const percent = span => Number((span * 100 / columns).toFixed(1)) + "%";
    const clamp = span => Math.max(minWidth, Math.min(columns, span));
    const copy = boxes => boxes.map(box => ({ ...box }));

    function mount(host, serverId) {
        host.innerHTML = `
            <div class="rules-head">
                <h3>Server rules</h3>
                ${tool("data-rule-undo", "Undo", "m8 4-5 5 5 5M4 9h11a5 5 0 0 1 0 10h-3")}
                ${tool("data-rule-redo", "Redo", "m16 4 5 5-5 5M20 9H9a5 5 0 0 0 0 10h3")}
                <button type="button" data-rule-preview aria-pressed="false">Preview</button>
            </div>
            <div class="rules-design">
                <div class="rule-add-tools">
                    <button type="button" data-rule-add-text>${icon("M5 7V4h14v3m-7-3v16m-4 0h8")}Text box</button>
                    <button type="button" data-rule-block>${icon("m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16")}Code block</button>
                    <button type="button" data-rule-import aria-expanded="false" aria-controls="rule-imports">
                        ${icon("M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5")}Import
                    </button>
                    <div class="rule-arrange" role="group" aria-label="Arrange all boxes">
                        <span>Arrange</span>
                        ${tool('data-rule-columns="1"', "Stack all boxes", "M3 4h18v16H3zM3 12h18")}
                        ${tool('data-rule-columns="2"', "Arrange in two columns", "M3 4h18v16H3zM12 4v16")}
                        ${tool('data-rule-columns="3"', "Arrange in three columns", "M3 4h18v16H3zM9 4v16M15 4v16")}
                    </div>
                </div>
                <section id="rule-imports" aria-label="Import code blocks" hidden>
                    <strong>Import a code block</strong>
                    <p>Choose a draft or server message to add a copy of its code.</p>
                    <div class="rule-sources"></div>
                    <p role="status"></p>
                    <button type="button" data-rule-more hidden>Load older attachments</button>
                </section>
                <div class="rule-tools" role="group" aria-label="Selected box">
                    <div class="rule-inline-tools">
                        <button type="button" data-rule-format="bold" title="Bold" aria-label="Bold"><b>B</b></button>
                        <button type="button" data-rule-format="italic" title="Italic" aria-label="Italic"><i>I</i></button>
                        <button type="button" data-rule-format="strike" title="Strikethrough" aria-label="Strikethrough"><s>S</s></button>
                        <button type="button" data-rule-format="code" title="Inline code" aria-label="Inline code">&lt;&gt;</button>
                    </div>
                    <div class="rule-align" role="group" aria-label="Text alignment">
                        ${tool('data-rule-align="left"', "Align left", "M4 5h16M4 10h10M4 15h16M4 20h8")}
                        ${tool('data-rule-align="center"', "Align centre", "M4 5h16M7 10h10M4 15h16M8 20h8")}
                        ${tool('data-rule-align="right"', "Align right", "M4 5h16M10 10h10M4 15h16M12 20h8")}
                    </div>
                    <select aria-label="Code language" data-rule-language hidden></select>
                    <label class="rule-width">Width<select data-rule-width aria-label="Box width"></select></label>
                    <button type="button" data-rule-fit title="Resize the height to fit the content">Auto height</button>
                    <div class="rule-order">
                        ${tool("data-rule-left", "Move left", "M20 12H4m7-7-7 7 7 7")}
                        ${tool("data-rule-up", "Move up", "M12 20V4m-7 7 7-7 7 7")}
                        ${tool("data-rule-down", "Move down", "M12 4v16m-7-7 7 7 7-7")}
                        ${tool("data-rule-right", "Move right", "M4 12h16m-7-7 7 7-7 7")}
                        ${tool("data-rule-duplicate", "Duplicate box", "M9 9h12v12H9zM15 6V3H3v12h3")}
                        ${tool("data-rule-remove", "Remove box", "M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7")}
                    </div>
                </div>
                <div class="rules-workspace" tabindex="0" aria-label="Rules canvas">
                    <div class="rule-grid rule-layout"></div>
                    <p class="rule-preview-empty" hidden>No rules have been added yet.</p>
                </div>
                <p class="rule-tip"></p>
            </div>
            <div class="rule-counts"><small data-rule-count></small><small data-mod-count></small></div>
            <p class="rule-issue" role="alert"></p>
            <span class="server-sr-only" role="status" data-rule-announcement></span>`;

        const find = selector => host.querySelector(selector);
        const grid = find(".rule-grid");
        const workspace = find(".rules-workspace");
        let previewing = false;
        const previewButton = find("[data-rule-preview]");
        const language = find("[data-rule-language]");
        const width = find("[data-rule-width]");
        const imports = find("#rule-imports");
        const importButton = find("[data-rule-import]");
        const sources = find(".rule-sources");
        const status = imports.querySelector('[role="status"]');
        const more = find("[data-rule-more]");
        const count = find("[data-mod-count]");
        const issue = find(".rule-issue");
        const undo = find("[data-rule-undo]");
        const redo = find("[data-rule-redo]");
        const announce = find("[data-rule-announcement]");
        const history = [];
        const future = [];
        const nodes = new WeakMap();
        let revision = 0;
        let cursor, typing, selected, baseline, state;
        let boxes = [];
        for (const [key, label] of Object.entries(format.languages)) language.add(new Option(label, key));
        for (let span = minWidth; span <= columns; span++) width.add(new Option(span + " · " + percent(span), String(span)));

        const current = () => boxes.indexOf(selected);
        const node = () => nodes.get(selected);
        const field = () => node().querySelector("textarea");
        const focus = () => (previewing ? workspace : field()).focus();
        const dirty = () => baseline !== undefined && baseline !== JSON.stringify(boxes);
        const focusHere = () => (previewing ? workspace : field()).focus({ preventScroll: true });
        const drag = window.omexiRuleDrag.mount(grid, {
            select(index) { select(boxes[index]); focusHere(); },
            move(index, x, y) { move(index, x, y); focusHere(); },
            resize(index, span, height) { resize(index, span, height); focusHere(); }
        });

        // Older browsers need a fresh measurement when text wraps at a new width.
        const sizing = CSS.supports("field-sizing: content") ? null : new ResizeObserver(entries => {
            for (const { target } of entries) {
                if (target.clientWidth === target.lastRuleWidth) continue;
                target.lastRuleWidth = target.clientWidth;
                fit(target);
            }
        });
        function fit(input) {
            if (!sizing || !input.clientWidth) return;
            input.style.height = "auto";
            input.style.height = input.scrollHeight + "px";
        }

        function sync() {
            state = layout.validate(boxes);
            const published = state.blocks?.length ?? boxes.filter(box => box.text.trim()).length;
            count.textContent = state.textLength.toLocaleString() + " / 4,000";
            find("[data-rule-count]").textContent = boxes.length + (boxes.length === 1 ? " box" : " boxes") +
                (published < boxes.length ? " · Empty boxes won’t be published" : "");
            issue.textContent = state.issue;
            undo.disabled = !history.length;
            redo.disabled = !future.length;
            return !state.issue;
        }

        function snapshot() {
            const input = field();
            return { boxes: copy(boxes), index: current(), start: input.selectionStart, end: input.selectionEnd };
        }

        // Group adjacent keystrokes, but keep each layout edit separately reversible.
        function remember(textBox = null) {
            const now = performance.now();
            if (!textBox || typing?.box !== textBox || now - typing.at > 800) {
                history.push(snapshot());
                if (history.length > 60) history.shift();
            }
            future.length = 0;
            typing = textBox ? { box: textBox, at: now } : null;
        }

        function changed() {
            host.dispatchEvent(new Event("rule-change"));
        }

        function restore(from, to) {
            if (!from.length) return;
            drag.cancel();
            to.push(snapshot());
            typing = null;
            const saved = from.pop();
            boxes = saved.boxes;
            draw(saved.index);
            field().setSelectionRange(saved.start, saved.end);
            changed();
            focus();
        }

        function setSize(box) {
            const card = nodes.get(box);
            card.style.setProperty("--rule-span", box.width);
            card.querySelector("[data-rule-percent]").textContent = box.width + " · " + percent(box.width);
            const edge = card.querySelector("[data-rule-resize]");
            edge.setAttribute("aria-valuenow", box.width);
            edge.setAttribute("aria-valuetext", percent(box.width));
        }

        function select(box) {
            if (!box) return;
            if (selected !== box) {
                node()?.removeAttribute("data-selected");
                typing = null;
                selected = box;
            }
            node().toggleAttribute("data-selected", true);
            const code = box.type === "code";
            find(".rule-inline-tools").hidden = previewing || code;
            find(".rule-align").hidden = code;
            language.hidden = previewing || !code;
            find("[data-rule-fit]").disabled = box.height === undefined;
            if (code) language.value = box.language;
            width.value = box.width;
            for (const button of host.querySelectorAll("[data-rule-align]")) {
                button.setAttribute("aria-pressed", String(button.dataset.ruleAlign === box.align));
            }
            const { x, y } = geometry.measure(grid)[current()];
            find("[data-rule-left]").disabled = !x;
            find("[data-rule-right]").disabled = x + box.width >= columns;
            find("[data-rule-up]").disabled = !y;
            find("[data-rule-down]").disabled = y === maxRows;
            find(".rule-tip").textContent = previewing
                ? "Drag a message to move it. Use the edges or corner to resize."
                : "Drag a header to move. Resize by the edges or corner. Each square is one step.";
            find("[data-rule-remove]").disabled = boxes.length === 1 && !box.text && !code;
        }

        function makeCard(box) {
            const card = document.createElement("div");
            card.dataset.ruleBox = box.type;
            card.className = "rule-cell";
            card.innerHTML = `
                <div class="rule-window"><div class="rule-content">
                <div class="rule-input">
                <div class="rule-box-head">
                    <button type="button" data-rule-grip title="Drag to place or use the arrow keys" aria-label="Move box">
                        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" stroke-width="3">
                            <path d="M5 3h.1M5 8h.1M5 13h.1M11 3h.1M11 8h.1M11 13h.1"/>
                        </svg>
                    </button>
                    <span data-rule-kind></span><span data-rule-percent></span>
                </div>
                <textarea dir="auto" rows="2"></textarea>
                <small data-rule-caret></small>
                </div>
                <div class="rule-face"></div>
                </div></div>
                <div data-rule-resize="width" role="slider" tabindex="0" aria-valuemin="${minWidth}" aria-valuemax="${columns}"></div>
                <div data-rule-resize="height" role="slider" tabindex="0" aria-valuemin="1" aria-valuemax="${maxRows}" aria-orientation="vertical"></div>
                <div data-rule-resize="both" title="Resize width and height"></div>`;
            const input = card.querySelector("textarea");
            const code = box.type === "code";
            if (code) {
                input.dataset.ruleCode = "";
                input.dir = "ltr";
                input.wrap = "off";
                input.spellcheck = false;
                input.placeholder = "Write code…";
                input.maxLength = 8000;
                window.omexiChatAttachments.bindCodeInput(input, { get value() { return box.language; } },
                    card.querySelector("[data-rule-caret]"));
            } else {
                input.dataset.modRules = "";
                input.placeholder = "Write a rule…";
                input.style.textAlign = box.align;
            }
            input.value = box.text;
            input.addEventListener("input", () => {
                if (input.value === box.text) return;
                fit(input);
                remember(box);
                box.text = input.value;
                find("[data-rule-remove]").disabled = boxes.length === 1 && !box.text && !code;
                changed();
            });
            card.addEventListener("focusin", () => select(box));
            card.addEventListener("pointerdown", event => {
                if (!event.target.closest("[data-rule-resize], .rule-box-head")) select(box);
            });
            card.addEventListener("click", event => {
                if (event.target.closest("[data-rule-grip]")) select(box);
                else if (!previewing && !event.target.closest("textarea, [data-rule-resize]")) input.focus();
            });
            card.querySelector('[data-rule-resize="width"]').addEventListener("keydown", event => {
                const values = { ArrowLeft: box.width - 1, ArrowRight: box.width + 1, Home: minWidth, End: columns };
                if (!Object.hasOwn(values, event.key)) return;
                event.preventDefault();
                resize(boxes.indexOf(box), clamp(values[event.key]));
            });
            card.querySelector('[data-rule-resize="height"]').addEventListener("keydown", event => {
                if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
                event.preventDefault();
                const index = boxes.indexOf(box);
                const rows = geometry.measure(grid)[index].height + (event.key === "ArrowUp" ? -1 : 1);
                resize(index, box.width, Math.min(maxRows, Math.max(1, rows)));
            });
            card.querySelector("[data-rule-grip]").addEventListener("keydown", event => {
                if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
                event.preventDefault();
                nudge(event.key.slice(5).toLowerCase());
                event.target.focus();
            });
            nodes.set(box, card);
            return card;
        }

        function draw(index) {
            const cards = boxes.map((box, i) => {
                const card = nodes.get(box) || makeCard(box);
                const name = box.type === "text" ? "Text" : format.languages[box.language];
                card.querySelector("[data-rule-kind]").textContent = name;
                card.querySelector("textarea").setAttribute("aria-label", name + " box " + (i + 1));
                card.querySelector("[data-rule-grip]").setAttribute("aria-label", "Move box " + (i + 1) + " with arrow keys");
                card.querySelector("[data-rule-resize]").setAttribute("aria-label", "Width of box " + (i + 1));
                card.querySelector('[data-rule-resize="height"]').setAttribute("aria-label", "Height of box " + (i + 1));
                setSize(box);
                return card;
            });
            sizing?.disconnect();
            grid.replaceChildren(...cards);
            paintCanvas();
            if (sizing) for (const input of grid.querySelectorAll("textarea")) sizing.observe(input);
            select(boxes[index]);
        }

        // The first manual edit pins the current flow layout. After that,
        // deleting a neighbour or changing the window size keeps empty space.
        function pin(positions) {
            boxes.forEach((box, i) => {
                if (box.x !== undefined) return;
                box.x = positions[i].x;
                box.y = positions[i].y;
            });
        }

        function place(index, x, y, span, height = boxes[index].height) {
            const box = boxes[index];
            remember();
            pin(geometry.measure(grid));
            Object.assign(box, { x, y, width: span });
            if (height === null) delete box.height;
            else if (height !== undefined) box.height = height;
            setSize(box);
            geometry.mount(grid, boxes, index);
            // Keep tab navigation and the plain-text copy in visual order.
            const order = [...boxes].sort(geometry.byPosition);
            if (order.some((item, i) => boxes[i] !== item)) {
                boxes = order;
                draw(boxes.indexOf(box));
            } else select(box);
            changed();
            announce.textContent = "Column " + (box.x + 1) + ", row " + (box.y + 1);
        }

        function move(index, x, y) {
            place(index, x, y, boxes[index].width);
        }

        function nudge(direction) {
            const index = current();
            const { x, y } = geometry.measure(grid)[index];
            const dx = { left: -1, right: 1 }[direction] ?? 0;
            const dy = { up: -1, down: 1 }[direction] ?? 0;
            const col = Math.max(0, Math.min(columns - selected.width, x + dx));
            const row = Math.max(0, Math.min(maxRows, y + dy));
            if (x === col && y === row) return;
            move(index, col, row);
            node().scrollIntoView({ block: "nearest", inline: "nearest" });
        }

        function resize(index, span, height) {
            const box = boxes[index];
            if (box.width === span && (height === undefined || height === box.height)) return;
            const { x, y } = geometry.measure(grid)[index];
            place(index, Math.min(x, columns - span), y, span, height);
        }

        function arrange(columns) {
            // Share the last row equally even if it has fewer boxes than the others.
            const spans = boxes.map((_, i) => {
                const rowStart = i - i % columns;
                return layout.columns / Math.min(columns, boxes.length - rowStart);
            });
            if (boxes.every((box, i) => box.x === undefined && box.width === spans[i])) return;
            remember();
            boxes.forEach((box, i) => {
                delete box.x;
                delete box.y;
                box.width = spans[i];
                setSize(box);
            });
            geometry.mount(grid, boxes);
            select(selected);
            changed();
            node().scrollIntoView({ block: "nearest", inline: "nearest" });
        }

        function showImports(open) {
            revision++;
            imports.hidden = !open;
            importButton.setAttribute("aria-expanded", String(open));
            sources.replaceChildren();
            if (!open) return;
            cursor = null;
            imports.scrollTop = 0;
            const draft = window.omexiCurrentServerCode(serverId);
            if (draft) sourceRow(draft, true);
            void loadSources();
        }

        function add(box, duplicate = false) {
            showImports(false);
            remember();
            const replace = !duplicate && box.type === "code" && boxes.length === 1 &&
                selected.type === "text" && !selected.text;
            if (replace) {
                box.width = selected.width;
                if (selected.x !== undefined) Object.assign(box, { x: selected.x, y: selected.y });
                boxes[0] = box;
            } else {
                // Keep existing boxes in place, even when a blank draft box
                // occupies space that will be empty on the published page.
                const positions = geometry.measure(grid);
                pin(positions);
                const source = current();
                const height = duplicate ? positions[source].height : Math.ceil(112 * columns / grid.clientWidth);
                Object.assign(box, geometry.vacancy(boxes, positions, source, box.width, height));
                boxes.push(box);
                boxes.sort(geometry.byPosition);
            }
            draw(boxes.indexOf(box));
            changed();
            focus();
        }

        function addCode(language = "text", text = "") {
            add({ type: "code", text, width: columns / 2, language, grid: columns });
        }

        function remove() {
            remember();
            const index = current();
            boxes.splice(index, 1);
            if (!boxes.length) boxes.push(emptyText());
            draw(Math.min(index, boxes.length - 1));
            changed();
            focus();
        }

        function inline(kind) {
            if (selected.type !== "text") return;
            const input = field();
            const { value, selectionStart: start, selectionEnd: end } = input;
            const change = window.omexiChatFormatting.formatSelection(value, start, end, kind);
            if (!change) return;
            typing = null;
            input.setRangeText(change.replacement, start, end);
            input.setSelectionRange(change.selectionStart, change.selectionEnd);
            input.dispatchEvent(new Event("input", { bubbles: true }));
            typing = null;
            focus();
        }

        // Edit and preview share the same live grid, pointer handling and undo
        // history. Only the contents of each box change between the two views.
        function paintCanvas() {
            let visible = 0;
            for (const box of boxes) {
                const card = nodes.get(box);
                card.hidden = previewing && !box.text.trim();
                const content = card.querySelector(".rule-face");
                if (card.hidden) continue;
                visible++;
                if (previewing) {
                    const face = format.face(box);
                    const grip = box.type === "code" ? face.firstElementChild : face;
                    grip.dataset.ruleGrip = "";
                    grip.title = "Drag to move";
                    content.replaceChildren(face);
                } else content.replaceChildren();
            }
            find(".rule-preview-empty").hidden = visible > 0;
            find(".rule-tools").hidden = !visible;
            geometry.mount(grid, boxes);
        }

        function setPreview(active) {
            drag.cancel();
            showImports(false);
            previewing = active;
            workspace.classList.toggle("rule-preview", active);
            workspace.toggleAttribute("data-rule-preview-body", active);
            find(".rule-add-tools").hidden = active;
            previewButton.textContent = active ? "Edit" : "Preview";
            previewButton.setAttribute("aria-pressed", String(active));
            paintCanvas();
            select(active && !selected.text.trim() ? boxes.find(box => box.text.trim()) || selected : selected);
        }

        function load(info, keep = false) {
            const source = info.blocks ?? layout.fromRules(info.rules);
            const next = source.length ? layout.toCanvas(source) : [emptyText()];
            baseline = JSON.stringify(next);
            if (keep || !dirty()) return;
            drag.cancel();
            history.length = future.length = 0;
            typing = null;
            boxes = next;
            draw(0);
            setPreview(previewing);
            sync();
        }

        function sourceRow(attachment, draft = false) {
            const row = document.createElement("button");
            row.type = "button";
            row.dataset.ruleSource = draft ? "draft" : attachment.id;
            const name = document.createElement("strong");
            const info = document.createElement("span");
            const excerpt = document.createElement("code");
            name.textContent = draft ? "Current chat draft" : "#" + attachment.channel_name;
            const language = format.normalize(attachment.language);
            info.textContent = (draft ? "" : attachment.username + " · " +
                new Date(attachment.created_at).toLocaleDateString() + " · ") + format.languages[language];
            excerpt.textContent = attachment.text.trim().split("\n", 1)[0].slice(0, 140);
            row.append(name, info, excerpt);
            row.addEventListener("click", () => addCode(language, attachment.text));
            sources.append(row);
        }

        async function loadSources() {
            const current = ++revision;
            more.hidden = true;
            status.textContent = "Loading server attachments…";
            try {
                const result = await window.omexiApi.getRuleAttachments(serverId, cursor);
                if (current !== revision) return;
                for (const item of result.attachments) sourceRow(item);
                cursor = result.next_cursor;
                more.hidden = !cursor;
                more.textContent = "Load older attachments";
                status.textContent = !cursor && !sources.childElementCount ? "There are no code blocks in this server yet." : "";
            } catch (error) {
                if (current !== revision) return;
                status.textContent = error.message || "Could not load attachments.";
                more.textContent = "Try again";
                more.hidden = false;
            }
        }

        previewButton.addEventListener("click", () => {
            setPreview(!previewing);
            focus();
        });
        undo.addEventListener("click", () => restore(history, future));
        redo.addEventListener("click", () => restore(future, history));
        find("[data-rule-add-text]").addEventListener("click", () => add(emptyText()));
        find("[data-rule-block]").addEventListener("click", () => addCode());
        for (const direction of ["up", "down", "left", "right"]) {
            find("[data-rule-" + direction + "]").addEventListener("click", () => nudge(direction));
        }
        find("[data-rule-duplicate]").addEventListener("click", () => add({ ...selected }, true));
        find("[data-rule-remove]").addEventListener("click", remove);
        find("[data-rule-fit]").addEventListener("click", () => resize(current(), selected.width, null));
        width.addEventListener("change", () => resize(current(), Number(width.value)));
        language.addEventListener("change", () => {
            remember();
            selected.language = language.value;
            const name = format.languages[language.value];
            node().querySelector("[data-rule-kind]").textContent = name;
            field().setAttribute("aria-label", name + " box " + (current() + 1));
            changed();
            focus();
        });
        for (const button of host.querySelectorAll("[data-rule-columns]")) {
            button.addEventListener("click", () => arrange(Number(button.dataset.ruleColumns)));
        }
        for (const button of host.querySelectorAll("[data-rule-format]")) {
            button.addEventListener("mousedown", event => event.preventDefault());
            button.addEventListener("click", () => inline(button.dataset.ruleFormat));
        }
        for (const button of host.querySelectorAll("[data-rule-align]")) {
            button.addEventListener("click", () => {
                const align = button.dataset.ruleAlign;
                if (selected.align === align) return;
                remember();
                selected.align = field().style.textAlign = align;
                if (previewing) paintCanvas();
                select(selected);
                changed();
                focus();
            });
        }
        importButton.addEventListener("click", () => showImports(imports.hidden));
        more.addEventListener("click", loadSources);
        host.addEventListener("keydown", event => {
            if (event.key === "Escape" && (!imports.hidden || previewing)) {
                event.preventDefault();
                event.stopPropagation();
                setPreview(false);
                focus();
            }
            if (event.isComposing || !(event.ctrlKey || event.metaKey) || event.altKey || !imports.hidden) return;
            const key = event.key.toLowerCase();
            if (key === "z" || key === "y") {
                event.preventDefault();
                if (key === "y" || event.shiftKey) restore(future, history);
                else restore(history, future);
            } else if (selected.type === "text" && event.target === field() && (key === "b" || key === "i")) {
                event.preventDefault();
                inline(key === "b" ? "bold" : "italic");
            }
        });

        load({ rules: "" });
        return {
            load, dirty, sync, focus,
            value: () => state.blocks,
            destroy() {
                revision++;
                drag.destroy();
                sizing?.disconnect();
                geometry.release(grid);

            }
        };
    }
    window.omexiServerRules = Object.freeze({ mount });
})();
