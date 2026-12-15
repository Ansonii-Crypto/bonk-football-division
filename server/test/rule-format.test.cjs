const test = require("node:test");
const assert = require("node:assert/strict");
const { parse, makeBlock, maxLength } = require("../../frontend/js/rule-format");

test("rule imports preserve code, delimiter lines and surrounding whitespace", () => {
    const text = "  **literal**\n```\n````\n\t<em>sample</em>\n";
    const sample = makeBlock(text, "html");
    const rules = "First\n" + sample.value + "\nThen\n" + makeBlock("x = 2", "py").value;
    const { blocks, issue } = parse(rules);
    assert.equal(issue, "");
    assert.equal(blocks.length, 2);
    assert.equal(blocks[0].language, "html");
    assert.equal(blocks[0].text, text);
    assert.equal(blocks[0].bodyStart, "First\n".length + sample.offset);
    assert.equal(blocks[1].language, "python");
    assert.equal(rules.slice(blocks[1].bodyStart, blocks[1].bodyEnd), "x = 2");
});

test("only paired line fences in a supported language are treated as code blocks", () => {
    assert.deepEqual(parse("Use `inline` and **bold**.").blocks, []);
    assert.deepEqual(parse("```js\nlet x = 1;").blocks, []);
    assert.deepEqual(parse("```bogus\nHello\n```").blocks, []);
    assert.equal(parse("``` JS\nlet x = 1;\n```").blocks[0].language, "javascript");
    assert.equal(parse(makeBlock("example", "unknown").value).blocks[0].language, "text");
});

test("server rules keep their text limit while full chat attachments have their own budget", () => {
    const code = makeBlock("y".repeat(8000), "css").value;
    assert.equal(parse(code).issue, "");
    assert.ok(parse(makeBlock("x".repeat(8001), "text").value).issue);
    assert.equal(parse("x".repeat(4000)).issue, "");
    assert.ok(parse("x".repeat(4001)).issue);
    assert.ok(parse("x".repeat(4001) + "\n" + code).issue);
    assert.ok(parse((code + "\n").repeat(Math.ceil(maxLength / code.length))).issue);
});
