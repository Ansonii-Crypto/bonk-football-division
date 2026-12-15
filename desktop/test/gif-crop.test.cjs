const test = require("node:test");
const assert = require("node:assert/strict");
const { cropGif } = require("../../frontend/js/gif-crop-worker");

const palette = "800000eac1a5edceb5";
const loop = "21ff0b4e45545343415045322e300301000000";
const single = "47494638396101000100" + palette;
const still = "2c0000000001000100000202440100";
const animation = Buffer.from([
    "47494638396102000100", palette, loop,
    "21f90404140000002c0100000001000100000202440100",
    "21f90408200000002c00000000010001000002024c0100",
    "3b"
].join(""), "hex");
const pixel = { x: 1, y: 0, w: 1, h: 1, width: 1, height: 1 };

test("GIF cropping keeps visible frames, transparency, loop count and delays for updates outside the crop", async () => {
    const { blob, size } = cropGif(animation, pixel, 1024);
    const result = Buffer.from(await blob.arrayBuffer());
    assert.equal(blob.type, "image/gif");
    assert.equal(result.length, size);
    assert.equal(result.toString("hex"), single + loop + "21f9040414000000" + still +
        "21f90405200000002c00000000010001008000000000000002024401003b");
});

test("GIF size preview counts the full result but never releases a file above the limit", () => {
    const { size } = cropGif(animation, pixel, 1024);
    assert.deepEqual(cropGif(animation, pixel, size - 1), { size, blob: null });
    assert.equal(cropGif(animation, pixel, size).blob.size, size);
    assert.throws(() => cropGif(animation.subarray(0, -5), pixel, 1024), /Incomplete GIF/);
});

test("interlaced GIFs sample the correct source row during resizing", async () => {
    // Interlaced row numbers 0, 2, 1, 3, containing palette indices 0, 1, 0, 1.
    const source = Buffer.from("47494638396101000400" + palette + "2c000000000100040040020404433005003b", "hex");
    const first = cropGif(source, { ...pixel, x: 0, h: 2 }, 1024);
    const last = cropGif(source, { ...pixel, x: 0, y: 2 }, 1024);
    assert.equal(Buffer.from(await first.blob.arrayBuffer()).toString("hex"), single + still + "3b");
    assert.equal(Buffer.from(await last.blob.arrayBuffer()).toString("hex"), single + still.replace("4401", "4c01") + "3b");
});
