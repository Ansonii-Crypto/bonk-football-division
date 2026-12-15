(() => {
    "use strict";

    const format = window.omexiRuleFormat;
    const layout = window.omexiRuleLayout;
    const icon = path => `<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
    const tool = (attr, label, path) => `<button type="button" ${attr} title="${label}" aria-label="${label}">${icon(path)}</button>`;
    const emptyText = () => ({ type: "text", text: "", width: 12, align: "left" });
    const percent = span => Math.round(span * 100 / 12) + "%";
    const clamp = span => Math.max(3, Math.min(12, span));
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
                    <div class="rule-order">
                        ${tool("data-rule-up", "Move earlier", "M12 20V4m-7 7 7-7 7 7")}
                        ${tool("data-rule-down", "Move later", "M12 4v16m-7-7 7 7 7-7")}
                        ${tool("data-rule-duplicate", "Duplicate box", "M9 9h12v12H9zM15 6V3H3v12h3")}
                        ${tool("data-rule-remove", "Remove box", "M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7")}
                    </div>
                </div>
                <div class="rules-workspace">
                    <div class="rule-grid"></div>
                </div>
                <p class="rule-tip">Drag the grip to reorder. Drag a right edge to resize. Heights adjust to the text.</p>
                <p class="rule-narrow-tip">Boxes stack on narrow screens. Widths apply on larger screens.</p>
            </div>
            <div class="rule-preview" data-rule-preview-body tabindex="0" aria-label="Rules preview" dir="auto" hidden></div>
            <div class="rule-counts"><small data-rule-count></small><small data-mod-count></small></div>
            <p class="rule-issue" role="alert"></p>
            <span class="server-sr-only" role="status" data-rule-announcement></span>`;

        const find = selector => host.querySelector(selector);
        const canvas = find(".rules-design");
        const grid = find(".rule-grid");
        const preview = find("[data-rule-preview-body]");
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
        for (let span = 3; span <= 12; span++) width.add(new Option(percent(span), String(span)));

        const current = () => boxes.indexOf(selected);
        const node = () => nodes.get(selected);
        const field = () => node().querySelector("textarea");
        const focus = () => preview.hidden ? field().focus() : preview.focus();
        const dirty = () => baseline !== undefined && baseline !== JSON.stringify(boxes);
        const drag = window.omexiRuleDrag.mount(grid, {
            select(index) {
                select(boxes[index]);
                field().focus({ preventScroll: true });
            },
            move,
            resize(index, span) {
                resize(index, span);
                field().focus({ preventScroll: true });
            }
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
            card.querySelector("[data-rule-percent]").textContent = percent(box.width);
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
            find(".rule-inline-tools").hidden = find(".rule-align").hidden = code;
            language.hidden = !code;
            if (code) language.value = box.language;
            width.value = box.width;
            for (const button of host.querySelectorAll("[data-rule-align]")) {
                button.setAttribute("aria-pressed", String(button.dataset.ruleAlign === box.align));
            }
            find("[data-rule-up]").disabled = current() === 0;
            find("[data-rule-down]").disabled = current() === boxes.length - 1;
            find("[data-rule-remove]").disabled = boxes.length === 1 && !box.text && !code;
        }

        function makeCard(box) {
            const card = document.createElement("div");
            card.dataset.ruleBox = box.type;
            card.innerHTML = `
                <div class="rule-box-head">
                    <button type="button" data-rule-grip title="Drag to reorder" aria-label="Move box">
                        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" stroke-width="3">
                            <path d="M5 3h.1M5 8h.1M5 13h.1M11 3h.1M11 8h.1M11 13h.1"/>
                        </svg>
                    </button>
                    <span data-rule-kind></span><span data-rule-percent></span>
                </div>
                <textarea dir="auto" rows="2"></textarea>
                <small data-rule-caret></small>
                <div data-rule-resize role="slider" tabindex="0" aria-valuemin="3" aria-valuemax="12"></div>`;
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
                if (!event.target.closest("[data-rule-resize], [data-rule-grip]")) select(box);
            });
            card.addEventListener("click", event => {
                if (event.target.closest("[data-rule-grip]")) select(box);
                else if (!event.target.closest("textarea, [data-rule-resize]")) input.focus();
            });
            const edge = card.querySelector("[data-rule-resize]");
            edge.addEventListener("keydown", event => {
                const values = { ArrowLeft: box.width - 1, ArrowRight: box.width + 1, Home: 3, End: 12 };
                if (!Object.hasOwn(values, event.key)) return;
                event.preventDefault();
                resize(boxes.indexOf(box), clamp(values[event.key]));
            });
            card.querySelector("[data-rule-grip]").addEventListener("keydown", event => {
                const direction = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[event.key];
                if (!direction) return;
                event.preventDefault();
                const index = boxes.indexOf(box);
                move(index, index + direction);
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
                card.querySelector("[data-rule-grip]").setAttribute("aria-label", "Reorder box " + (i + 1) + " with arrow keys");
                card.querySelector("[data-rule-resize]").setAttribute("aria-label", "Width of box " + (i + 1));
                setSize(box);
                return card;
            });
            sizing?.disconnect();
            grid.replaceChildren(...cards);
            if (sizing) for (const input of grid.querySelectorAll("textarea")) sizing.observe(input);
            select(boxes[index]);
        }

        function move(from, to) {
            if (!boxes[from] || !boxes[to] || from === to) return;
            remember();
            boxes.splice(to, 0, boxes.splice(from, 1)[0]);
            draw(to);
            changed();
            node().scrollIntoView({ block: "nearest" });
            announce.textContent = "Moved to box " + (to + 1) + " of " + boxes.length;
        }

        function resize(index, span) {
            const box = boxes[index];
            select(box);
            if (box.width === span) return;
            remember();
            box.width = span;
            setSize(box);
            width.value = span;
            changed();
        }

        function arrange(columns) {
            // Share the last row equally even if it has fewer boxes than the others.
            const spans = boxes.map((_, i) => {
                const rowStart = i - i % columns;
                return 12 / Math.min(columns, boxes.length - rowStart);
            });
            if (boxes.every((box, i) => box.width === spans[i])) return;
            remember();
            boxes.forEach((box, i) => {
                box.width = spans[i];
                setSize(box);
            });
            width.value = selected.width;
            changed();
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
            const at = replace ? 0 : current() + 1;
            if (!duplicate) {
                // Fit a new box into the remaining columns if there's room for one.
                let used = 0;
                for (const item of boxes.slice(0, at)) used = (used + item.width > 12 ? 0 : used) + item.width;
                box.width = used <= 9 ? Math.min(12 - used, selected.width) : selected.width;
            }
            boxes.splice(at, replace ? 1 : 0, box);
            draw(at);
            changed();
            focus();
        }

        function addCode(language = "text", text = "") {
            add({ type: "code", language, text, width: 12 });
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

        function setPreview(active) {
            drag.cancel();
            showImports(false);
            canvas.hidden = undo.hidden = redo.hidden = active;
            preview.hidden = !active;
            previewButton.textContent = active ? "Edit" : "Preview";
            previewButton.setAttribute("aria-pressed", String(active));
            if (active) {
                format.renderBlocks(preview, boxes.filter(box => box.text.trim()), "No rules have been added yet.");
                preview.scrollTop = 0;
            } else preview.replaceChildren();
        }

        function load(info, keep = false) {
            const source = info.blocks ?? layout.fromRules(info.rules);
            const next = source.length ? copy(source) : [emptyText()];
            baseline = JSON.stringify(next);
            if (keep || !dirty()) return;
            drag.cancel();
            history.length = future.length = 0;
            typing = null;
            boxes = next;
            draw(0);
            setPreview(!preview.hidden);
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
            setPreview(preview.hidden);
            focus();
        });
        undo.addEventListener("click", () => restore(history, future));
        redo.addEventListener("click", () => restore(future, history));
        find("[data-rule-add-text]").addEventListener("click", () => add(emptyText()));
        find("[data-rule-block]").addEventListener("click", () => addCode());
        find("[data-rule-up]").addEventListener("click", () => move(current(), current() - 1));
        find("[data-rule-down]").addEventListener("click", () => move(current(), current() + 1));
        find("[data-rule-duplicate]").addEventListener("click", () => add({ ...selected }, true));
        find("[data-rule-remove]").addEventListener("click", remove);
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
                select(selected);
                changed();
                focus();
            });
        }
        importButton.addEventListener("click", () => showImports(imports.hidden));
        more.addEventListener("click", loadSources);
        host.addEventListener("keydown", event => {
            if (event.key === "Escape" && (!imports.hidden || !preview.hidden)) {
                event.preventDefault();
                event.stopPropagation();
                setPreview(false);
                focus();
            }
            if (event.isComposing || !(event.ctrlKey || event.metaKey) || event.altKey || !preview.hidden || !imports.hidden) return;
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
            destroy() { revision++; drag.destroy(); sizing?.disconnect(); }
        };
    }
    window.omexiServerRules = Object.freeze({ mount });
})();
