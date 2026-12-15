const test = require("node:test");
const assert = require("node:assert/strict");
const { maxImageBytes, readInlineImage } = require("../src/validate");

const gif = Buffer.from("47494638396101000100800000eac1a5edceb52c00000000010001000002024401003b", "hex");
const encode = bytes => "data:image/gif;base64," + bytes.toString("base64");

test("group and server media use the decoded file size for the 4 MB limit", () => {
    assert.equal(maxImageBytes, 4 * 1024 * 1024);
    const bytes = Buffer.alloc(maxImageBytes + 1);
    gif.copy(bytes);
    assert.equal(readInlineImage(encode(bytes.subarray(0, -1))).bytes.length, maxImageBytes);
    assert.equal(readInlineImage(encode(bytes)), null);
});

test("inline media requires a supported, matching file signature and canonical base64", () => {
    assert.deepEqual(readInlineImage(encode(gif)), { bytes: gif, type: "image/gif" });
    assert.equal(readInlineImage(encode(gif).replace("image/gif", "image/png")), null);
    assert.equal(readInlineImage(encode(gif) + "*"), null);
    assert.equal(readInlineImage("data:image/svg+xml,<svg/>"), null);
});
