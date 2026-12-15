(() => {
    "use strict";

    const model = window.omexiRuleFormat;
    const format = window.omexiChatFormatting;
    const icon = path => `<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;

    function mount(host, serverId) {
        host.innerHTML = `
            <div class="rules-head">
                <label for="mod-rules-text">Server rules</label>
                <button type="button" data-rule-preview aria-pressed="false">Preview</button>
            </div>
            <p id="mod-rules-copy">Everyone in this server can read the rules.</p>
            <div class="rule-tools" role="group" aria-label="Format rules">
                <div class="rule-inline-tools">
                    <button type="button" data-rule-format="bold" title="Bold" aria-label="Bold"><b>B</b></button>
                    <button type="button" data-rule-format="italic" title="Italic" aria-label="Italic"><i>I</i></button>
                    <button type="button" data-rule-format="strike" title="Strikethrough" aria-label="Strikethrough"><s>S</s></button>
                    <button type="button" data-rule-format="code" title="Inline code" aria-label="Inline code">&lt;&gt;</button>
                </div>
                <button type="button" data-rule-block aria-expanded="false" aria-controls="rule-languages">
                    ${icon("m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16")}Code block
                </button>
                <button type="button" data-rule-import aria-expanded="false" aria-controls="rule-imports">
                    ${icon("M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5")}Import
                </button>
            </div>
            <div id="rule-languages" role="group" aria-label="Code block language" hidden></div>
            <section id="rule-imports" aria-label="Import code blocks" hidden>
                <strong>Import a code block</strong>
                <p>Choose a draft or server message. A copy of the code will be inserted at your cursor.</p>
                <div class="rule-sources"></div>
                <p role="status"></p>
                <button type="button" data-rule-more hidden>Load older attachments</button>
            </section>
            <textarea id="mod-rules-text" data-mod-rules maxlength="${model.maxLength}" rows="10"
                aria-describedby="mod-rules-copy" dir="auto" placeholder="Write the rules for this server here…"></textarea>
            <div class="rule-preview" data-rule-preview-body tabindex="0" aria-label="Rules preview" dir="auto" hidden></div>
            <div class="rule-counts"><small data-rule-caret></small><small data-mod-count></small></div>
            <p class="rule-issue" role="alert"></p>`;
        const find = selector => host.querySelector(selector);
        const field = find("[data-mod-rules]");
        const preview = find("[data-rule-preview-body]");
        const previewButton = find("[data-rule-preview]");
        const tools = find(".rule-tools");
        const languages = find("#rule-languages");
        const blockButton = find("[data-rule-block]");
        const imports = find("#rule-imports");
        const importButton = find("[data-rule-import]");
        const sources = find(".rule-sources");
        const status = imports.querySelector('[role="status"]');
        const more = find("[data-rule-more]");
        const count = find("[data-mod-count]");
        const issue = find(".rule-issue");
        let revision = 0;
        let cursor;
        let parsed, previous;

        function documentState() {
            if (previous !== field.value) {
                previous = field.value;
                parsed = model.parse(previous);
            }
            return parsed;
        }

        const currentBlock = () => documentState().blocks.find(block =>
            field.selectionStart >= block.start && field.selectionStart < block.end && field.selectionEnd <= block.end);
        const updateCaret = window.omexiChatAttachments.bindCodeInput(field, null, find("[data-rule-caret]"), () => {
            const block = currentBlock();
            return block && field.selectionStart >= block.bodyStart && field.selectionEnd <= block.bodyEnd ? block : null;
        });

        function sync() {
            const state = documentState();
            count.textContent = state.textLength.toLocaleString() + " / 4,000" +
                (state.blocks.length ? " · " + state.blocks.length + (state.blocks.length === 1 ? " code block" : " code blocks") : "");
            issue.textContent = state.issue;
            field.setAttribute("aria-invalid", String(Boolean(state.issue)));
            updateCaret();
            if (!preview.hidden) model.render(preview, field.value.trim(), "Start writing to preview your rules.");
            return !state.issue;
        }

        function showPanel(panel = null) {
            revision++;
            sources.replaceChildren();
            imports.hidden = panel !== imports;
            languages.hidden = panel !== languages;
            blockButton.setAttribute("aria-expanded", String(!languages.hidden));
            importButton.setAttribute("aria-expanded", String(!imports.hidden));
        }

        function setPreview(active) {
            showPanel();
            previewButton.setAttribute("aria-pressed", String(active));
            find("[data-rule-caret]").hidden = active;
            previewButton.textContent = active ? "Write" : "Preview";
            tools.hidden = field.hidden = active;
            preview.hidden = !active;
            sync();
            if (active) preview.scrollTop = 0;
        }

        function edit(start, end, replacement, anchor, head = anchor) {
            if (field.value.length - (end - start) + replacement.length > model.maxLength) {
                issue.textContent = "There isn’t enough space for that edit. Shorten the rules first.";
                return;
            }
            showPanel();
            field.focus();
            field.setSelectionRange(start, end);
            // Use a native undo step where available, just as in the chat code editor.
            if (!document.execCommand?.("insertText", false, replacement)) {
                field.setRangeText(replacement, start, end);
                field.dispatchEvent(new Event("input", { bubbles: true }));
            }
            field.setSelectionRange(anchor, head);
            updateCaret();
        }

        function inline(kind) {
            const { value, selectionStart: start, selectionEnd: end } = field;
            if (currentBlock()) {
                issue.textContent = "Inline formatting applies outside code blocks.";
                return;
            }
            const change = format.formatSelection(value, start, end, kind);
            if (change) edit(start, end, change.replacement, change.selectionStart, change.selectionEnd);
        }

        function addBlock(language, imported) {
            const active = currentBlock();
            let start = field.selectionStart;
            let end = field.selectionEnd;
            if (active && imported === undefined) {
                const label = active.fence + language;
                const offset = label.length + 1 - (active.bodyStart - active.start);
                const caret = Math.min(Math.max(start, active.bodyStart), active.bodyEnd);
                edit(active.start, active.bodyStart - 1, label, caret + offset);
                return;
            }
            if (imported !== undefined) start = end = active ? active.end : end;
            const text = imported ?? field.value.slice(start, end);
            const block = model.makeBlock(text, language);
            const before = start && field.value[start - 1] !== "\n" ? "\n" : "";
            const after = field.value[end] === "\n" ? "" : "\n";
            const caret = start + before.length + (imported === undefined ? block.offset : block.value.length + 1);
            edit(start, end, before + block.value + after, caret, caret + (imported === undefined ? text.length : 0));
        }

        function sourceRow(attachment, draft = false) {
            const row = document.createElement("button");
            row.type = "button";
            row.dataset.ruleSource = draft ? "draft" : attachment.id;
            const name = document.createElement("strong");
            const info = document.createElement("span");
            const excerpt = document.createElement("code");
            name.textContent = draft ? "Current chat draft" : "#" + attachment.channel_name;
            const language = model.normalize(attachment.language);
            info.textContent = (draft ? "" : attachment.username + " · " +
                new Date(attachment.created_at).toLocaleDateString() + " · ") + model.languages[language];
            excerpt.textContent = attachment.text.trim().split("\n", 1)[0].slice(0, 140);
            row.append(name, info, excerpt);
            row.addEventListener("click", () => addBlock(language, attachment.text));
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
            (preview.hidden ? field : preview).focus();
        });
        tools.querySelectorAll("[data-rule-format]").forEach(button =>
            button.addEventListener("click", () => inline(button.dataset.ruleFormat)));
        for (const [key, label] of Object.entries(model.languages)) {
            const button = document.createElement("button");
            button.type = "button";
            button.dataset.ruleLanguage = key;
            button.textContent = label;
            button.addEventListener("click", () => addBlock(key));
            languages.append(button);
        }
        blockButton.addEventListener("click", () => {
            showPanel(languages.hidden ? languages : null);
            const active = currentBlock();
            for (const button of languages.children) {
                button.setAttribute("aria-pressed", String(active?.language === button.dataset.ruleLanguage));
            }
        });
        importButton.addEventListener("click", () => {
            showPanel(imports.hidden ? imports : null);
            if (imports.hidden) return;
            imports.scrollTop = 0;
            cursor = null;
            const draft = window.omexiCurrentServerCode(serverId);
            if (draft) sourceRow(draft, true);
            void loadSources();
        });
        more.addEventListener("click", loadSources);
        host.addEventListener("keydown", event => {
            if (event.key === "Escape" && (!imports.hidden || !languages.hidden || !preview.hidden)) {
                event.preventDefault();
                event.stopPropagation();
                setPreview(false);
                field.focus();
            }
            if (event.target !== field || !(event.ctrlKey || event.metaKey) || event.altKey) return;
            if (event.key.length !== 1 || !/^[bi]$/i.test(event.key)) return;
            const kind = event.key.toLowerCase() === "b" ? "bold" : "italic";
            event.preventDefault();
            inline(kind);
        });

        return { field, sync, reset: () => setPreview(false), destroy: () => { revision++; } };
    }
    window.omexiServerRules = Object.freeze({ mount });
})();
