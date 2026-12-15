// Read older plain-text rules and generate fenced code for legacy readers.
// The layout editor and member view share the same formatting functions.
(() => {
    "use strict";

    const languages = Object.freeze({
        text: "Plain text", html: "HTML", css: "CSS", javascript: "JavaScript", python: "Python"
    });
    const maxLength = 36000;
    const aliases = { js: "javascript", py: "python" };
    const normalize = name => Object.hasOwn(languages, name) ? name
        : Object.hasOwn(aliases, name) ? aliases[name] : "text";

    function parse(source) {
        const blocks = [];
        let start = 0;
        let open;
        let textLength = source.length;
        // Only a matching delimiter line ends a block. This also lets
        // examples of the rules syntax appear verbatim inside code.
        for (const line of source.split("\n")) {
            const match = /^(`{3,})(?:[ \t]*(text|html|css|javascript|js|python|py))?[ \t]*$/i.exec(line);
            if (match) {
                if (!open) {
                    open = {
                        start, fence: match[1], language: normalize(match[2]?.toLowerCase()),
                        bodyStart: start + line.length + 1
                    };
                } else if (!match[2] && match[1] === open.fence) {
                    const bodyEnd = Math.max(start - 1, open.bodyStart);
                    const text = source.slice(open.bodyStart, bodyEnd);
                    blocks.push({ ...open, text, bodyEnd, end: start + line.length });
                    textLength -= text.length;
                    open = null;
                }
            }
            start += line.length + 1;
        }
        let issue = "";
        if (source.length > maxLength) issue = "Keep the full rule document within 36,000 characters.";
        else if (blocks.some(block => block.text.length > 8000)) issue = "Each code block can contain up to 8,000 characters.";
        else if (textLength > 4000) issue = "Keep the rule text and formatting within 4,000 characters.";
        return { blocks, textLength, issue };
    }

    function makeBlock(text, language) {
        const reserved = new Set(Array.from(text.matchAll(/^(`{3,})[ \t]*$/gm), match => match[1].length));
        let size = 3;
        while (reserved.has(size)) size++;
        const fence = "`".repeat(size);
        const prefix = fence + normalize(language) + "\n";
        return { value: prefix + text + "\n" + fence, offset: prefix.length };
    }

    const model = { languages, maxLength, normalize, parse, makeBlock };
    if (typeof module === "object" && module.exports) {
        module.exports = Object.freeze(model);
        return;
    }

    const escapeText = value => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    const emptyRules = "The owner hasn’t published any rules yet.";

    function textBox(text) {
        const paragraph = document.createElement("div");
        paragraph.className = "rule-text";
        paragraph.dir = "auto";
        // Use the chat formatter with escaping, without resolving pings.
        paragraph.innerHTML = window.omexiChatFormatting.render(text, escapeText);
        return paragraph;
    }

    function codeBox({ text, language }) {
        const section = document.createElement("section");
        section.className = "rule-code";
        const label = document.createElement("div");
        language = normalize(language);
        label.textContent = languages[language];
        section.append(label);
        section.insertAdjacentHTML("beforeend", window.omexiChatAttachments.codeMarkup({ text, language }, escapeText));
        return section;
    }

    function clear(target) {
        const grid = target.querySelector(".rule-layout");
        if (grid) window.omexiRuleCanvas.release(grid);
        target.replaceChildren();
    }

    function face(box) {
        if (box.type === "code") return codeBox(box);
        const text = textBox(box.text);
        text.style.textAlign = box.align;
        text.dataset.ruleTextAlign = box.align;
        return text;
    }

    function renderBlocks(target, blocks, empty = emptyRules) {
        const scroll = [target.scrollLeft, target.scrollTop];
        clear(target);
        const visible = window.omexiRuleLayout.toCanvas(blocks.filter(box => box.text.trim()));
        target.classList.toggle("is-empty", !visible.length);
        if (!visible.length) {
            target.textContent = empty;
            return;
        }
        const grid = document.createElement("div");
        grid.className = "rule-layout";
        for (const box of visible) {
            const cell = document.createElement("div");
            cell.className = "rule-cell";
            cell.innerHTML = '<div class="rule-window"><div class="rule-content"></div></div>';
            cell.querySelector(".rule-content").append(face(box));
            grid.append(cell);
        }
        const frame = document.createElement("div");
        frame.className = "rule-canvas-frame";
        frame.append(grid);
        target.append(frame);
        window.omexiRuleCanvas.mount(grid, visible);
        target.scrollTo(...scroll);
    }

    function render(target, source, empty = emptyRules) {
        renderBlocks(target, window.omexiRuleLayout.fromRules(source), empty);
    }
    window.omexiRuleFormat = Object.freeze({ ...model, render, renderBlocks, clear, face });
})();
