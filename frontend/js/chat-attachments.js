(() => {
    "use strict";

    const codeWidths = [25, 50, 75, 100];
    const codePositions = ["left", "center", "right"];
    const codePosition = (block) => codePositions.includes(block?.position) ? block.position : "right";
    const isCodeBlock = (block) => block && typeof block.text === "string" && block.text.trim() && codeWidths.includes(block.width);
    const lineCount = (text) => text.split("\n").length;
    const languages = { html: "HTML", css: "CSS", javascript: "JavaScript", python: "Python", text: "Plain text" };
    const codeLanguage = (block) => Object.hasOwn(languages, block?.language) ? block.language : "text";
    const indentWidth = 4;
    const indentStep = " ".repeat(indentWidth);
    const closingBrackets = { "{": "}", "[": "]", "(": ")" };
    const voidElements = new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
    const rawTextElements = new Set(["script", "style", "textarea", "title"]);
    const highlightedBlocks = new Map();

    function htmlClosingTag(before) {
        const tags = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][\w.:-]*)(?=[\s/>]|$)((?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^"'<>])*)(>|$)/gi;
        let rawText = "";
        for (const [, slash, name, attributes, end] of before.matchAll(tags)) {
            if (!name) continue;
            const tag = name.toLowerCase();
            if (rawText) {
                if (slash && end && tag === rawText) rawText = "";
                continue;
            }
            if (slash || attributes.trimEnd().endsWith("/") || voidElements.has(tag)) continue;
            if (end) {
                if (rawTextElements.has(tag)) rawText = tag;
                continue;
            }
            if (!/^(?:"[^"]*"|'[^']*'|[^"'])*$/.test(attributes)) continue;
            return "</" + name + ">";
        }
        return "";
    }

    function bindCodeInput(field, languageInput, caret, locate = null) {
        const region = () => locate ? locate() : { language: languageInput.value, bodyStart: 0 };
        const updateCaret = () => {
            const offset = field.selectionDirection === "backward" ? field.selectionStart : field.selectionEnd;
            const block = region();
            if (!block) {
                caret.textContent = "";
                return;
            }
            const lines = field.value.slice(block.bodyStart, offset).split("\n");
            const column = Array.from(lines.at(-1)).length + 1;
            caret.textContent = "Line " + lines.length + ", column " + column;
        };
        for (const event of ["input", "focus", "selectionchange", "select"]) {
            field.addEventListener(event, updateCaret);
        }

        const replaceSelection = (event, text, caretOffset = text.length) => {
            const { selectionStart, selectionEnd, maxLength } = field;
            if (maxLength >= 0 && field.value.length - selectionEnd + selectionStart + text.length > maxLength) return;
            event.preventDefault();
            // The browser's text insertion command keeps the replacement in the undo history.
            const inserted = document.activeElement === field && document.execCommand?.("insertText", false, text);
            if (!inserted) {
                field.setRangeText(text);
                field.dispatchEvent(new Event("input", { bubbles: true }));
            }
            field.setSelectionRange(selectionStart + caretOffset, selectionStart + caretOffset);
            updateCaret();
        };

        field.addEventListener("keydown", (event) => {
            if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
            if (event.key !== "Tab" && event.key !== "Enter") return;
            const block = region();
            if (!block) return;
            const before = field.value.slice(block.bodyStart, field.selectionStart);
            const line = before.slice(before.lastIndexOf("\n") + 1);
            if (event.key === "Tab" && !event.shiftKey) {
                let column = 0;
                for (const character of line) column += character === "\t" ? indentWidth - column % indentWidth : 1;
                event.preventDefault();
                replaceSelection(event, " ".repeat(indentWidth - column % indentWidth));
            } else if (event.key === "Enter" && block.language !== "text") {
                const language = block.language;
                const indent = line.match(/^[\t ]*/)[0];
                const trimmed = line.trimEnd();
                const closer = language === "html"
                    ? (trimmed.endsWith(">") ? htmlClosingTag(before.trimEnd().slice(0, -1)) : "")
                    : closingBrackets[trimmed.at(-1)];
                const nested = closer || (language === "python" && line.trimEnd().endsWith(":"));
                if (!indent && !nested) return;
                const nextLine = "\n" + indent + (nested ? indentStep : "");
                const following = field.value.slice(field.selectionEnd);
                const onSeparateLine = closer && following.slice(0, closer.length).toLowerCase() === closer.toLowerCase();
                replaceSelection(event, nextLine + (onSeparateLine ? "\n" + indent : ""), nextLine.length);
            }
        });

        field.addEventListener("beforeinput", (event) => {
            const block = region();
            if (block?.language !== "html" || event.isComposing || event.inputType !== "insertText" ||
                event.data !== ">" || field.selectionStart !== field.selectionEnd) return;
            const before = field.value.slice(block.bodyStart, field.selectionStart);
            const closer = htmlClosingTag(before);
            if (!closer || field.value.slice(field.selectionEnd).trimStart().toLowerCase().startsWith(closer.toLowerCase())) return;
            replaceSelection(event, ">" + closer, 1);
        });
        return updateCaret;
    }

    function highlightedCode(block, escapeHtml) {
        const language = codeLanguage(block);
        const prism = window.Prism;
        const grammar = prism?.languages[language];
        if (language === "text" || !grammar) return escapeHtml(block.text);
        const key = language + "\n" + block.text;
        if (!highlightedBlocks.has(key)) {
            if (highlightedBlocks.size >= 64) highlightedBlocks.delete(highlightedBlocks.keys().next().value);
            highlightedBlocks.set(key, prism.highlight(block.text, grammar, language));
        }
        return highlightedBlocks.get(key);
    }

    function mountCaptionSlots(fields, textarea) {
        const descriptions = {
            above: ["Write above", "Message above the code block"],
            left: ["Side note", "Left side note"],
            right: ["Side note", "Right side note"],
            below: ["Continue below", "Message below the code block"]
        };
        const slots = Array.from(fields.querySelectorAll("[data-chat-caption-slot]"), (element) => {
            const name = element.dataset.chatCaptionSlot;
            const editor = element.querySelector(".chat-caption-editor");
            const mirror = element.querySelector(".chat-caption-mirror");
            const toggle = element.querySelector(".chat-side-note-toggle");
            const [placeholder, label] = descriptions[name];
            return { name, element, editor, mirror, toggle, text: mirror.querySelector("span"), placeholder, label,
                value: "", selection: [0, 0], scrollTop: 0, expanded: false };
        });
        // The order also determines how the plain-text message is assembled.
        const [above, left, right, below] = slots;
        let active = above;
        let block = null;

        function noteFits(slot, attachment) {
            return attachment?.width < 100 && codePosition(attachment) !== slot.name;
        }

        function parts() {
            return (block ? slots : [above]).map((slot) => slot === active ? textarea.value : slot.value);
        }

        function refresh() {
            fields.classList.toggle("has-code", Boolean(block));
            fields.classList.toggle("is-code-full", block?.width === 100);
            fields.dataset.draftPosition = codePosition(block);
            fields.style.setProperty("--chat-draft-code-width", block ? `${block.width}%` : "");
            textarea.placeholder = block ? active.placeholder : "Write a message...";
            textarea.setAttribute("aria-label", block ? active.label : "Write a message");
            for (const slot of slots) {
                slot.element.hidden = slot.toggle ? !noteFits(slot, block) : !block && slot !== above;
                slot.editor.hidden = Boolean(slot.toggle) && !slot.expanded;
                slot.mirror.hidden = slot === active;
                slot.mirror.classList.toggle("is-empty", !slot.value);
                slot.text.textContent = slot.value || slot.placeholder;
                slot.mirror.setAttribute("aria-label", slot.value ? `${slot.label}. ${slot.value}` : slot.label);
                if (slot.toggle) {
                    const action = slot.expanded ? "Hide" : slot.value ? "Show" : "Add";
                    const label = `${action} ${slot.label.toLowerCase()}`;
                    slot.toggle.setAttribute("aria-expanded", String(slot.expanded));
                    slot.toggle.setAttribute("aria-label", label);
                    slot.toggle.title = label;
                }
            }
        }

        function resize() {
            // Reuse the normal composer autosize and attachment positioning.
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
        }

        function storeActive() {
            active.value = textarea.value;
            active.selection = [textarea.selectionStart, textarea.selectionEnd, textarea.selectionDirection];
            active.scrollTop = textarea.scrollTop;
        }

        function restore(slot, focus, caret) {
            active = slot;
            if (textarea.parentElement !== slot.editor) slot.editor.prepend(textarea);
            if (textarea.value !== slot.value) textarea.value = slot.value;
            refresh();
            resize();
            if (focus) textarea.focus({ preventScroll: true });
            textarea.setSelectionRange(...(caret == null ? slot.selection : [caret, caret]));
            textarea.scrollTop = slot.scrollTop;
        }

        function moveTo(slot, caret) {
            if (!block || slot === active) return;
            storeActive();
            restore(slot, true, caret);
        }

        textarea.addEventListener("keydown", (event) => {
            if (!block || event.defaultPrevented || event.isComposing ||
                event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
            const { selectionStart, selectionEnd, value } = textarea;
            if (selectionStart !== selectionEnd) return;
            const atStart = selectionStart === 0;
            const atEnd = selectionEnd === value.length;
            const leftOpen = left.expanded && noteFits(left, block);
            const rightOpen = right.expanded && noteFits(right, block);
            const firstOpenNote = leftOpen ? left : rightOpen ? right : null;
            let target;

            if (event.key === "ArrowUp" && atStart) {
                if (active === below) target = firstOpenNote ?? above;
                else if (active.toggle) target = above;
            } else if (event.key === "ArrowDown" && atEnd) {
                if (active === above) target = firstOpenNote ?? below;
                else if (active.toggle) target = below;
            } else if (event.key === "ArrowLeft" && atStart && active === right && leftOpen) {
                target = left;
            } else if (event.key === "ArrowRight" && atEnd && active === left && rightOpen) {
                target = right;
            }

            if (!target) return;
            const enterAtEnd = event.key === "ArrowUp" || event.key === "ArrowLeft";
            event.preventDefault();
            moveTo(target, enterAtEnd ? target.value.length : 0);
            textarea.scrollTop = enterAtEnd ? textarea.scrollHeight : 0;
        });

        for (const slot of slots) {
            slot.mirror.addEventListener("focus", () => moveTo(slot));
            slot.mirror.addEventListener("click", () => moveTo(slot));
            slot.mirror.addEventListener("pointerdown", (event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                const caret = document.caretRangeFromPoint?.(event.clientX, event.clientY);
                moveTo(slot, slot.value && caret?.startContainer === slot.text.firstChild ? caret.startOffset : null);
            });
            slot.toggle?.addEventListener("click", () => {
                slot.expanded = !slot.expanded;
                if (slot.expanded) moveTo(slot);
                else if (slot === active) moveTo(below);
                else refresh();
            });
        }

        return {
            get hasBlock() { return Boolean(block); },
            parts,
            load(next, values) {
                block = next;
                slots.forEach((slot, index) => {
                    slot.value = values[index];
                    slot.selection = [slot.value.length, slot.value.length];
                    slot.expanded = Boolean(slot.toggle && slot.value);
                });
                restore(slots.find((slot) => slot.value) ?? above, false);
            },
            setBlock(next) {
                if (next === block) return;
                const wasFocused = document.activeElement === textarea;
                storeActive();
                let target = active;
                if (!block && next) {
                    const lineEnd = above.value.indexOf("\n", textarea.selectionStart);
                    if (lineEnd !== -1) {
                        below.value = above.value.slice(lineEnd + 1);
                        above.value = above.value.slice(0, lineEnd);
                    }
                    above.selection = [above.value.length, above.value.length];
                    target = below;
                } else if (block && !next) {
                    above.value = parts().filter(Boolean).join("\n");
                    above.selection = [above.value.length, above.value.length];
                    target = above;
                    for (const slot of slots) {
                        if (slot === above) continue;
                        slot.value = "";
                        slot.selection = [0, 0];
                        slot.scrollTop = 0;
                        slot.expanded = false;
                    }
                } else if (next) {
                    const lostNotes = [left, right].filter((slot) => !noteFits(slot, next));
                    const carriedText = lostNotes.map((slot) => slot.value).filter(Boolean);
                    if (carriedText.length) below.value = [...carriedText, below.value].filter(Boolean).join("\n");
                    for (const slot of lostNotes) {
                        slot.value = "";
                        slot.selection = [0, 0];
                        slot.scrollTop = 0;
                        slot.expanded = false;
                        if (target === slot) target = below;
                    }
                }
                block = next;
                restore(target, wasFocused);
            }
        };
    }

    function mount(composer, messageField) {
        const control = composer.querySelector("[data-chat-attachment-control]");
        const plus = control.querySelector("[data-chat-attachment-toggle]");
        const menu = control.querySelector("[data-chat-attachment-options]");
        const option = menu.querySelector("[data-chat-attachment-add-code]");
        const editor = composer.querySelector("[data-chat-code-editor]");
        const codeInput = editor.querySelector("[data-chat-code-input]");
        const languageInput = editor.querySelector("[data-chat-code-language]");
        const updateCodeCaret = bindCodeInput(codeInput, languageInput, editor.querySelector("[data-chat-code-caret]"));
        const widthButton = editor.querySelector("[data-chat-code-width]");
        const positionButtons = editor.querySelectorAll("[data-chat-code-position]");
        const use = editor.querySelector("[data-chat-code-use]");
        const remove = editor.querySelector("[data-chat-code-remove]");
        const fields = composer.querySelector("[data-chat-draft-fields]");
        const draftButton = composer.querySelector("[data-chat-code-draft]");
        const draftText = draftButton.querySelector("[data-chat-code-draft-text]");
        const preview = composer.querySelector("[data-chat-code-preview]");
        const previewCode = preview.querySelector("[data-chat-code-preview-text]");
        const previewScroll = preview.querySelector("pre");
        const editFields = fields.cloneNode(true);
        const captions = mountCaptionSlots(fields, messageField);

        let draft = null;
        let beforeEditing = null;
        let sentWidth = 50;
        let sentPosition = "right";
        let previewCloseTimer;
        let restoringFocus = false;

        function syncDraft() {
            const hasDraft = Boolean(draft);
            if (hasDraft && editor.hidden) draftText.innerHTML = highlightedCode(draft, escapeCode);
            else draftText.textContent = draft?.text ?? "";
            const lines = hasDraft ? lineCount(draft.text) : 0;
            draftButton.hidden = !hasDraft || !captions.hasBlock;
            draftButton.style.setProperty("--chat-draft-code-lines", String(lines));
            draftButton.setAttribute("aria-label", hasDraft ? `Edit code block, ${lines} ${lines === 1 ? "line" : "lines"}` : "Edit code block");
            option.querySelector("[data-chat-attachment-option-label]").textContent = hasDraft ? "Edit code block" : "Attach code block";
            use.disabled = !hasDraft;
            remove.hidden = !hasDraft && !beforeEditing;
            positionPreview();
        }

        function syncPanels() {
            plus.setAttribute("aria-expanded", String(!menu.hidden || !editor.hidden));
            draftButton.setAttribute("aria-expanded", String(!editor.hidden));
        }

        function closeEditor(cancel = false) {
            if (editor.hidden) return;
            if (cancel) draft = beforeEditing;
            beforeEditing = null;
            editor.hidden = true;
            captions.setBlock(draft);
            syncDraft();
            syncPanels();
        }

        function openEditor() {
            if (!editor.hidden) return;
            closePreview();
            menu.hidden = true;
            beforeEditing = draft;
            codeInput.value = draft?.text ?? "";
            languageInput.value = codeLanguage(draft);
            sentWidth = draft?.width ?? 50;
            sentPosition = codePosition(draft);
            editor.hidden = false;
            syncEditorControls();
            syncDraft();
            syncPanels();
            codeInput.focus({ preventScroll: true });
            updateCodeCaret();
        }

        function nextWidth() {
            return codeWidths[(codeWidths.indexOf(sentWidth) + 1) % codeWidths.length];
        }

        function syncEditorControls() {
            widthButton.dataset.width = String(sentWidth);
            widthButton.textContent = `${sentWidth}%`;
            widthButton.title = `Sent width ${sentWidth}%. Change to ${nextWidth()}%`;
            widthButton.setAttribute("aria-label", widthButton.title);
            for (const button of positionButtons) {
                button.setAttribute("aria-pressed", String(button.dataset.chatCodePosition === sentPosition));
            }
        }

        function readEditor() {
            const attachment = { text: codeInput.value, width: sentWidth };
            if (sentPosition !== "right") attachment.position = sentPosition;
            if (languageInput.value !== "text") attachment.language = languageInput.value;
            const nextDraft = isCodeBlock(attachment) ? attachment : null;
            if (nextDraft?.text !== draft?.text || nextDraft?.width !== draft?.width || nextDraft?.position !== draft?.position ||
                nextDraft?.language !== draft?.language) {
                draft = nextDraft;
                syncDraft();
            }
        }

        plus.addEventListener("click", () => {
            closePreview();
            if (!editor.hidden) {
                closeEditor();
                return;
            }
            menu.hidden = !menu.hidden;
            syncPanels();
            if (!menu.hidden) option.focus({ preventScroll: true });
        });
        option.addEventListener("click", openEditor);
        draftButton.addEventListener("click", () => {
            if (editor.hidden) openEditor();
            else codeInput.focus({ preventScroll: true });
        });
        codeInput.addEventListener("input", readEditor);
        languageInput.addEventListener("change", readEditor);
        widthButton.addEventListener("click", () => {
            sentWidth = nextWidth();
            syncEditorControls();
            readEditor();
        });
        for (const button of positionButtons) {
            button.addEventListener("click", () => {
                sentPosition = button.dataset.chatCodePosition;
                syncEditorControls();
                readEditor();
            });
        }
        use.addEventListener("click", () => {
            closeEditor();
            messageField.focus({ preventScroll: true });
        });
        remove.addEventListener("click", () => {
            draft = null;
            syncDraft();
            closeEditor();
            messageField.focus({ preventScroll: true });
        });
        editor.querySelector("[data-chat-code-cancel]").addEventListener("click", () => {
            closeEditor(true);
            (draftButton.hidden ? plus : draftButton).focus({ preventScroll: true });
        });

        composer.addEventListener("keydown", (event) => {
            if (event.key !== "Escape") return;
            if (preview.matches(":popover-open")) {
                event.preventDefault();
                event.stopPropagation();
                closePreview(preview.contains(document.activeElement));
                return;
            }
            if (menu.hidden && editor.hidden) return;
            event.preventDefault();
            event.stopPropagation();
            menu.hidden = true;
            closeEditor(true);
            syncPanels();
            plus.focus({ preventScroll: true });
        });
        for (const type of ["pointerdown", "focusin"]) {
            document.addEventListener(type, (event) => {
                if (!insidePreview(event.target)) closePreview();
                if (!control.contains(event.target)) {
                    menu.hidden = true;
                    syncPanels();
                }
            });
        }

        function closePreview(restoreFocus = false) {
            window.clearTimeout(previewCloseTimer);
            if (!preview.matches(":popover-open")) return;
            restoringFocus = true;
            preview.hidePopover();
            if (restoreFocus && !draftButton.hidden) draftButton.focus({ preventScroll: true });
            restoringFocus = false;
        }

        function positionPreview() {
            if (!preview.matches(":popover-open")) return;
            const bounds = draftButton.getBoundingClientRect();
            if (!bounds.width || bounds.bottom <= 0 || bounds.top >= window.innerHeight) return closePreview();
            const { width, height } = preview.getBoundingClientRect();
            const margin = 10;
            const left = Math.max(margin, Math.min(bounds.right - width, window.innerWidth - width - margin));
            const preferredTop = bounds.top - height - 6 >= margin ? bounds.top - height - 6 : bounds.bottom + 6;
            const top = Math.max(margin, Math.min(preferredTop, window.innerHeight - height - margin));
            preview.style.left = left + "px";
            preview.style.top = top + "px";
        }

        function showPreview() {
            if (!draft || !editor.hidden || !menu.hidden || restoringFocus) return;
            window.clearTimeout(previewCloseTimer);
            if (!preview.matches(":popover-open")) {
                previewCode.innerHTML = highlightedCode(draft, escapeCode);
                preview.showPopover();
                previewScroll.scrollTop = 0;
                previewScroll.scrollLeft = 0;
            }
            positionPreview();
        }

        const insidePreview = (target) => target instanceof Node && (draftButton.contains(target) || preview.contains(target));
        function leavePreview(event) {
            if (insidePreview(event.relatedTarget)) return;
            if (preview.contains(document.activeElement) || draftButton.matches(":focus-visible")) return;
            window.clearTimeout(previewCloseTimer);
            previewCloseTimer = window.setTimeout(closePreview, 150);
        }
        draftButton.addEventListener("pointerenter", (event) => {
            if (event.pointerType !== "touch") showPreview();
        });
        draftButton.addEventListener("pointerleave", leavePreview);
        draftButton.addEventListener("focus", () => {
            if (draftButton.matches(":focus-visible")) showPreview();
        });
        preview.addEventListener("pointerenter", () => window.clearTimeout(previewCloseTimer));
        preview.addEventListener("pointerleave", leavePreview);
        new ResizeObserver(positionPreview).observe(fields);
        document.addEventListener("scroll", positionPreview, { capture: true, passive: true });
        window.addEventListener("resize", positionPreview);

        return {
            currentCode() {
                return draft ? { language: codeLanguage(draft), text: draft.text } : null;
            },
            edit(editorRoot, body, block) {
                body = typeof body === "string" ? body : "";
                if (!isCodeBlock(block)) {
                    const field = document.createElement("textarea");
                    field.rows = 3;
                    field.dataset.editTextarea = "";
                    field.setAttribute("aria-label", "Edit message");
                    field.value = body;
                    field.setSelectionRange(body.length, body.length);
                    editorRoot.prepend(field);
                    return { field, submission: () => ({ text: field.value }) };
                }

                const layout = editFields.cloneNode(true);
                layout.classList.add("chat-edit-fields");
                layout.querySelector("[data-chat-code-preview]").remove();
                const lane = layout.querySelector("[data-chat-code-lane]");
                lane.innerHTML = codeMarkup(block, escapeCode);
                const field = layout.querySelector("textarea");
                field.removeAttribute("style");
                field.dataset.editTextarea = "";
                for (const toggle of layout.querySelectorAll(".chat-side-note-toggle")) {
                    const note = toggle.nextElementSibling;
                    note.id += "-edit";
                    toggle.setAttribute("aria-controls", note.id);
                }
                editorRoot.prepend(layout);
                const editorCaptions = mountCaptionSlots(layout, field);
                const parts = readCaptionParts(body, block.caption_lengths, codePosition(block), block.width === 100);
                editorCaptions.load(block, parts ?? [body, "", "", ""]);
                return { field, submission: () => captionSubmission(block, editorCaptions.parts()) };
            },
            submission() {
                closeEditor();
                const attachment = draft;
                const parts = captions.parts().map((part) => part.trim());
                return {
                    ...captionSubmission(attachment, parts),
                    sameAttachment: () => draft === attachment,
                    sameText: () => {
                        const current = captions.parts();
                        return current.length === parts.length && parts.every((part, index) => part === current[index].trim());
                    }
                };
            },
            reset() {
                draft = null;
                menu.hidden = true;
                closeEditor();
                captions.setBlock(null);
                syncDraft();
                syncPanels();
            }
        };
    }

    function captionSubmission(block, parts) {
        const trimmed = parts.map((part) => part.trim());
        return {
            text: trimmed.filter(Boolean).join("\n"),
            codeBlock: block ? { ...block, caption_lengths: trimmed.map((part) => part.length) } : block
        };
    }

    const escapeCode = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

    function codeMarkup(block, escapeHtml) {
        const lines = lineCount(block.text);
        const language = codeLanguage(block);
        const label = language === "text" ? "Code block" : languages[language] + " code block";
        return `<pre class="chat-code-block" data-message-code data-code-language="${language}" tabindex="0" aria-label="${label}, ${lines} ${lines === 1 ? "line" : "lines"}"><code>${highlightedCode(block, escapeHtml)}</code></pre>`;
    }

    function readCaptionParts(body, lengths, position, fullWidth) {
        if (typeof body !== "string" || !Array.isArray(lengths) || lengths.length !== 4) return null;
        if ((lengths[1] && (fullWidth || position === "left")) ||
            (lengths[2] && (fullWidth || position === "right"))) return null;

        const parts = [];
        let offset = 0;
        for (const length of lengths) {
            if (!Number.isSafeInteger(length) || length < 0) return null;
            if (!length) {
                parts.push("");
                continue;
            }
            if (offset > 0) {
                if (body[offset] !== "\n") return null;
                offset++;
            }
            if (length > body.length - offset) return null;
            const text = body.slice(offset, offset + length);
            if (text.trim() !== text) return null;
            parts.push(text);
            offset += length;
        }
        return offset === body.length ? parts : null;
    }

    function render(block, body, escapeHtml, renderText) {
        const paragraph = () => `<p class="dm-text">${renderText(body)}</p>`;
        if (!isCodeBlock(block)) return paragraph();
        const position = codePosition(block);
        const fullWidth = block.width === 100;
        const code = codeMarkup(block, escapeHtml);
        const captions = readCaptionParts(body, block.caption_lengths, position, fullWidth);
        const classes = ["chat-code-message", `position-${position}`];
        if (fullWidth) classes.push("is-full-width");
        if (body) classes.push("has-text");
        let content;

        if (captions) {
            classes.push("has-caption-regions");
            const renderCaption = (text, region) => text
                ? `<p class="dm-text chat-code-caption-${region}">${renderText(text)}</p>`
                : "";
            const [above, left, right, below] = captions;
            content = renderCaption(above, "above") + renderCaption(left, "left") + code +
                renderCaption(right, "right") + renderCaption(below, "below");
        } else {
            content = (body ? paragraph() : "") + code;
        }

        return `<div class="${classes.join(" ")}" style="--chat-code-width:${block.width}%">${content}</div>`;
    }

    window.omexiChatAttachments = Object.freeze({ mount, render, isCodeBlock, codeMarkup, bindCodeInput });
})();
