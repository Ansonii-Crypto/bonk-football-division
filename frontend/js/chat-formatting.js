(() => {
    "use strict";

    const markers = { bold: "**", italic: "*", strike: "~~", code: "`" };
    const tags = { "**": "strong", "*": "em", "_": "em", "~~": "s" };
    const markerPattern = /\*{1,3}(?!\*)|(?<!~)~~(?!~)|(?<!_)_(?!_)/y;
    const escapePattern = /[\\`*_~]/;

    function formatSelection(value, start, end, kind) {
        const marker = markers[kind];
        if (!Object.hasOwn(markers, kind)) return null;
        const selected = value.slice(start, end);
        const first = selected.search(/\S/);
        const last = first < 0 ? 0 : selected.trimEnd().length;
        const text = selected.slice(Math.max(0, first), last);
        const before = first < 0 ? selected : selected.slice(0, first);
        const after = first < 0 ? "" : selected.slice(last);
        let delimiter = marker;
        let padding = "";
        if (kind === "code") {
            for (const match of text.matchAll(/`+/g)) {
                if (match[0].length >= delimiter.length) delimiter = marker.repeat(match[0].length + 1);
            }
            if (text.startsWith(marker) || text.endsWith(marker)) padding = " ";
        }
        const selectionStart = start + before.length + delimiter.length + padding.length;
        return {
            replacement: before + delimiter + padding + text + padding + delimiter + after,
            selectionStart,
            selectionEnd: selectionStart + text.length
        };
    }

    function backtickCount(text, index) {
        let end = index + 1;
        while (text[end] === "`") end += 1;
        return end - index;
    }

    function readCode(text, start, length) {
        for (let end = text.indexOf("`", start); end !== -1;) {
            const run = backtickCount(text, end);
            if (run === length) {
                const raw = text.slice(start, end);
                const keepPadding = !raw.startsWith(" ") || !raw.endsWith(" ") || !raw.trim();
                return { value: keepPadding ? raw : raw.slice(1, -1), end: end + run };
            }
            end = text.indexOf("`", end + run);
        }
        return null;
    }

    function render(text, escapeText, renderPlain = escapeText) {
        if (typeof text !== "string" || !text) return "";
        if (!escapePattern.test(text)) return renderPlain(text);
        const frames = [{ marker: "", content: "" }];
        let plain = "";
        const flush = () => {
            frames.at(-1).content += renderPlain(plain);
            plain = "";
        };

        for (let index = 0; index < text.length;) {
            const character = text[index];
            const next = text[index + 1];
            if (character === "\\" && next && escapePattern.test(next)) {
                plain += next;
                index += 2;
                continue;
            }
            if (character === "`") {
                const length = backtickCount(text, index);
                const code = readCode(text, index + length, length);
                if (code) {
                    flush();
                    frames.at(-1).content += `<code>${escapeText(code.value)}</code>`;
                    index = code.end;
                } else {
                    plain += character.repeat(length);
                    index += length;
                }
                continue;
            }
            const frame = frames.at(-1);
            const marker = frame.marker;
            if (marker && text.startsWith(marker, index) && (plain || frame.content) && /\S/.test(text[index - 1] || "")
                && (marker !== "_" || !/\w/.test(next || ""))) {
                flush();
                frames.pop();
                const tag = tags[marker];
                frames.at(-1).content += `<${tag}>${frame.content}</${tag}>`;
                index += marker.length;
                continue;
            }
            markerPattern.lastIndex = index;
            const matched = markerPattern.exec(text);
            if (matched) {
                const run = matched[0];
                const opening = run === "***" ? "**" : run;
                const canOpen = /\S/.test(text[index + opening.length] || "")
                    && (opening !== "_" || !/\w/.test(text[index - 1] || ""))
                    && !frames.some((entry) => entry.marker === opening);
                if (canOpen) {
                    flush();
                    frames.push({ marker: opening, content: "" });
                    index += opening.length;
                    continue;
                }
                plain += run;
                index += run.length;
                continue;
            }
            plain += character;
            index += 1;
        }

        flush();
        while (frames.length > 1) {
            const unclosed = frames.pop();
            frames.at(-1).content += escapeText(unclosed.marker) + unclosed.content;
        }
        return frames[0].content;
    }

    function mount(composer, field) {
        const control = composer?.querySelector("[data-chat-format-control]");
        if (!control || !field) return () => {};
        const toggle = control.querySelector("[data-chat-format-toggle]");
        const options = control.querySelector("[data-chat-format-options]");
        const close = () => {
            options.hidden = true;
            toggle.setAttribute("aria-expanded", "false");
        };
        toggle.addEventListener("click", () => {
            if (!options.hidden) {
                close();
                return;
            }
            options.hidden = false;
            toggle.setAttribute("aria-expanded", "true");
            options.querySelector("button").focus({ preventScroll: true });
        });
        options.addEventListener("click", (event) => {
            const button = event.target.closest("[data-chat-format-action]");
            if (!button) return;
            const { selectionStart, selectionEnd } = field;
            const edit = formatSelection(field.value, selectionStart, selectionEnd, button.dataset.chatFormatAction);
            if (!edit) return;
            field.setRangeText(edit.replacement, selectionStart, selectionEnd);
            close();
            field.focus({ preventScroll: true });
            field.setSelectionRange(edit.selectionStart, edit.selectionEnd);
            field.dispatchEvent(new Event("input", { bubbles: true }));
        });
        control.addEventListener("keydown", (event) => {
            if (event.key !== "Escape" || options.hidden) return;
            event.preventDefault();
            event.stopPropagation();
            close();
            toggle.focus({ preventScroll: true });
        });
        for (const eventName of ["pointerdown", "focusin"]) {
            document.addEventListener(eventName, (event) => {
                if (!options.hidden && !control.contains(event.target)) close();
            });
        }
        return close;
    }

    // The server checks the same plain-text spans that the client turns into
    // mention buttons. Code and backticks across separate captions stay literal.
    function containsPing(body, block) {
        if (!body.includes("<@")) return false;
        let found = false;
        const scan = (text) => render(text, () => "", (plain) => {
            if (/<@[1-9]\d{0,15}>/.test(plain)) found = true;
            return "";
        });
        if (block?.caption_lengths) {
            let offset = 0;
            for (const length of block.caption_lengths) {
                if (!length) continue;
                scan(body.slice(offset, offset + length));
                offset += length + 1;
            }
        } else scan(body);
        return found;
    }

    const api = Object.freeze({ formatSelection, render, mount, containsPing });
    if (typeof module === "object" && module.exports) module.exports = api;
    else window.omexiChatFormatting = api;
})();
