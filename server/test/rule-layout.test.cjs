const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const format = require("../../frontend/js/rule-format");
const { fromRules, validate, serialize } = require("../../frontend/js/rule-layout");

const textBox = text => ({ type: "text", text, width: 12, align: "left" });
const codeBox = (text, language = "text") => ({ type: "code", text, width: 12, language });

test("legacy rules split on paragraph boundaries and keep lists, indentation and code intact", () => {
    const code = "\n  let example = 5;  \n```\n````\n";
    const paragraphs = [textBox("**Welcome**"), textBox("1. Keep it friendly.\n   Stay on topic.")];
    const rules = paragraphs.map(p => p.text).join("\n \n") + "\n\n" +
        format.makeBlock(code, "js").value + "\n\nMore:\n```py\n  pass\n```";
    const expected = [...paragraphs, codeBox(code, "javascript"), textBox("More:"), codeBox("  pass", "python")];
    assert.deepEqual(fromRules(rules.replaceAll("\n", "\r\n")), expected);
    assert.deepEqual(fromRules(serialize(expected)), expected);
    assert.deepEqual(fromRules("  \n "), []);
    assert.deepEqual(fromRules("a\n```js\nunfinished"), [textBox("a\n```js\nunfinished")]);
});

test("blank draft boxes are ignored without trimming nonempty text or code", () => {
    const boxes = [textBox(" "), textBox("  Hello\r\n  world  "), codeBox("\t"), codeBox("  \n  foo\n\n")];
    const result = validate(boxes);
    assert.equal(result.issue, "");
    assert.deepEqual(result.blocks, [textBox("  Hello\n  world  "), boxes[3]]);
    assert.equal(boxes[1].text, "  Hello\r\n  world  ");
    assert.equal(format.parse(result.rules).blocks[0].text, boxes[3].text);
    assert.deepEqual(validate([textBox(""), codeBox(" ")]), { issue: "", blocks: [], textLength: 0, rules: "" });
});

test("canvas positions survive validation and preserve the reading order for older clients", () => {
    const origin = { ...textBox("First"), width: 3, x: 0, y: 0 };
    const right = { ...codeBox("  pass", "python"), width: 5, x: 7, y: 65535 };
    const auto = textBox("Last");
    const boxes = [right, origin, auto];
    const result = validate(boxes);
    assert.equal(result.issue, "");
    assert.deepEqual(result.blocks, boxes);
    assert.equal(result.rules, serialize([codeBox("  pass", "python"), textBox("First"), auto]));
    assert.deepEqual(validate([{ ...origin, text: "" }, right]).blocks, [right]);
});

test("canvas positions require both integer coordinates and must fit the box width", () => {
    const box = { ...textBox("Hello"), width: 6 };
    for (const point of [
        { x: 0 }, { y: 0 }, { x: 0, y: undefined }, { x: null, y: 0 }, { x: "0", y: 0 },
        { x: -1, y: 0 }, { x: 0, y: -1 }, { x: 0.5, y: 0 }, { x: 0, y: 0.5 },
        { x: 7, y: 0 }, { x: 0, y: 65536 }, { x: 0, y: 0, extra: 1 }
    ]) {
        const result = validate([box, { ...box, ...point }]);
        assert.ok(result.issue, JSON.stringify(point));
        assert.deepEqual(result.blocks, []);
    }
});

test("layouts preserve legacy documents at both limits and enforce each budget", () => {
    const fences = ["js", "py", "", "css"].map(lang => "\n```" + lang + "\n" + "x".repeat(8000) + "\n```").join("");
    const legacy = "y".repeat(format.maxLength - fences.length) + fences;
    assert.equal(format.parse(legacy).issue, "");
    const { rules, issue, textLength } = validate(fromRules(legacy));
    assert.equal(issue, "");
    assert.equal(textLength, 4000);
    assert.equal(rules, legacy);
    assert.equal(validate([textBox("x".repeat(4000))]).issue, "");
    assert.ok(validate([textBox("x".repeat(3999)), textBox("y")]).issue);
    assert.ok(validate([textBox(format.makeBlock("x".repeat(5000), "text").value)]).issue);
    assert.ok(validate([codeBox("x".repeat(8001))]).issue);
    assert.ok(validate(Array(5).fill(codeBox("x".repeat(7500)))).issue);
});

test("adding layout storage leaves existing rules and later publications intact across upgrades", async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "omexi-rule-layout-"));
    const previous = process.env.OMEXI_DATA_DIR;
    process.env.OMEXI_DATA_DIR = directory;
    const { db, run, get } = require("../src/db");
    const { initModeration } = require("../src/moderation");
    t.after(async () => {
        await new Promise(resolve => db.close(resolve));
        if (previous === undefined) delete process.env.OMEXI_DATA_DIR;
        else process.env.OMEXI_DATA_DIR = previous;
        assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
        await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
    });
    await run("CREATE TABLE servers (id INTEGER PRIMARY KEY)");
    await run("INSERT INTO servers VALUES (1)");
    await run("CREATE TABLE server_rules (server_id INTEGER PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE, rules TEXT NOT NULL)");
    const rules = "House rules\n\nBe kind.\n```py\n  pass\n```";
    await run("INSERT INTO server_rules VALUES (1, ?)", [rules]);
    await initModeration();
    const read = () => get("SELECT rules, blocks_json FROM server_rules WHERE server_id = 1");
    assert.deepEqual(await read(), { rules, blocks_json: null });
    const blocks_json = JSON.stringify(fromRules(rules));
    await run("UPDATE server_rules SET blocks_json = ?", [blocks_json]);
    await initModeration();
    assert.deepEqual(await read(), { rules, blocks_json });
});
