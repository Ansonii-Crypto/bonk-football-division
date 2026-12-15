// Shared by the rules editor and the server. The layout is authoritative.
// A fenced text version keeps published rules readable by older clients.
((create) => {
    if (typeof module === "object" && module.exports) module.exports = create(require("./rule-format"));
    else window.omexiRuleLayout = create(window.omexiRuleFormat);
})((format) => {
    "use strict";

    const lineBreaks = text => text.replace(/\r\n?/g, "\n");
    const maxFormatting = 4000;
    const maxCode = 8000;
    const aliases = { text: "", javascript: "js", python: "py" };

    function fromRules(source) {
        const rules = lineBreaks(source || "");
        const blocks = [];
        const addText = text => {
            // A soft line break belongs to its paragraph, including in lists.
            const content = text.replace(/^(?:[ \t]*\n)+/, "").replace(/(?:\n[ \t]*)+$/, "");
            for (const part of content.split(/\n[ \t]*\n(?:[ \t]*\n)*/)) {
                if (part.trim()) blocks.push({ type: "text", text: part, width: 12, align: "left" });
            }
        };
        let cursor = 0;
        for (const code of format.parse(rules).blocks) {
            addText(rules.slice(cursor, code.start));
            blocks.push({ type: "code", text: code.text, width: 12, language: code.language });
            cursor = code.end + 1;
        }
        addText(rules.slice(cursor));
        return blocks;
    }

    function flatten(blocks, compact) {
        const parts = [];
        for (const [index, block] of blocks.entries()) {
            if (index) parts.push(block.type === "text" && blocks[index - 1].type === "text" ? "\n\n" : "\n");
            if (block.type === "text") {
                parts.push(block.text);
                continue;
            }
            // makeBlock chooses a delimiter that cannot close inside the code.
            const { value, offset } = format.makeBlock(block.text, block.language);
            if (compact && Object.hasOwn(aliases, block.language)) {
                parts.push(value.slice(0, offset - block.language.length - 1), aliases[block.language], value.slice(offset - 1));
            } else {
                parts.push(value);
            }
        }
        return parts.join("");
    }

    function validate(input) {
        const invalid = issue => ({ issue, textLength: 0, rules: "", blocks: [] });
        if (!Array.isArray(input)) return invalid("Expected a list of rule boxes.");
        const blocks = [];
        let codeLength = 0;
        let length = 0;
        let longCode = false;
        for (const block of input) {
            if (!block || typeof block.text !== "string" || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(block.text)) {
                return invalid("A rule box contains invalid text.");
            }
            const { type, width, align, language } = block;
            if (!Number.isInteger(width) || width < 3 || width > 12) return invalid("Choose a box width from 3 to 12.");
            if (type === "text") {
                if (!["left", "center", "right"].includes(align)) return invalid("Choose a text alignment.");
            } else if (type === "code") {
                if (typeof language !== "string" || !Object.hasOwn(format.languages, language)) {
                    return invalid("Choose a supported code language.");
                }
            } else return invalid("Unknown rule box type.");
            if (Object.keys(block).length !== 4) return invalid("Unexpected rule box fields.");
            const text = lineBreaks(block.text);
            if (!text.trim()) continue;
            length += text.length;
            if (length > format.maxLength) return invalid("Keep the full rule document within 36,000 characters.");
            if (type === "code") {
                codeLength += text.length;
                if (text.length > maxCode) longCode = true;
                blocks.push({ type, text, width, language });
            } else {
                blocks.push({ type, text, width, align });
            }
        }
        let rules = flatten(blocks, false);
        // Expanding a legacy js/py/plain fence must not invalidate rules that
        // already used the entire formatting or document budget.
        if (rules.length - codeLength > maxFormatting || rules.length > format.maxLength) rules = flatten(blocks, true);
        const textLength = rules.length - codeLength;
        let issue = "";
        if (rules.length > format.maxLength) issue = "Keep the full rule document within 36,000 characters.";
        else if (longCode) issue = "Each code block can contain up to 8,000 characters.";
        else if (textLength > maxFormatting) issue = "Keep the rule text and formatting within 4,000 characters.";
        return { issue, textLength, rules, blocks };
    }

    return Object.freeze({ fromRules, validate, serialize: blocks => validate(blocks).rules });
});
