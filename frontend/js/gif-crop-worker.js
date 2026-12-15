"use strict";

// Work on palette indices, rather than composited RGBA snapshots. This keeps
// transparency, disposal, frame delays and local palettes intact across a crop.
function decodeIndices(data, depth, width, height, interlaced) {
    const clear = 1 << depth;
    const prefix = new Uint16Array(4096);
    const suffix = new Uint8Array(4096);
    const stack = new Uint8Array(4097);
    const pixels = new Uint8Array(width * height);
    let bit = 0, bits = depth + 1, next = clear + 2, previous = -1, first;
    let written = 0, row = 0, pass = 0, column = 0;
    const strides = [8, 8, 4, 2], starts = [0, 4, 2, 1];
    while (written < pixels.length) {
        if (bit + bits > data.length * 8) throw new Error("Incomplete frame");
        const at = Math.floor(bit / 8);
        const packed = data[at] | data[at + 1] << 8 | data[at + 2] << 16;
        const code = (packed >>> (bit & 7)) & ((1 << bits) - 1);
        bit += bits;
        if (code === clear) {
            bits = depth + 1;
            next = clear + 2;
            previous = -1;
            continue;
        }
        if (code === clear + 1 || code > next || (code === next && previous < 0)) throw new Error("Invalid code");
        let current = code, count = 0;
        if (current === next) {
            stack[count++] = first;
            current = previous;
        }
        while (current >= clear) {
            stack[count++] = suffix[current];
            current = prefix[current];
        }
        stack[count++] = first = current;
        if (previous >= 0 && next < 4096) {
            prefix[next] = previous;
            suffix[next++] = first;
            if (next === 1 << bits && bits < 12) bits++;
        }
        previous = code;
        while (count) {
            pixels[row * width + column++] = stack[--count];
            written++;
            if (column === width) {
                column = 0;
                if (!interlaced) row++;
                else {
                    row += strides[pass];
                    while (row >= height && pass < 3) row = starts[++pass];
                }
            }
        }
    }
    return pixels;
}

function compress(indices, depth, write) {
    const clear = 1 << depth, table = new Map();
    const block = new Uint8Array(255);
    let count = 0, pending = 0, nbits = 0, bits = depth + 1, next = clear + 2;
    function flush() {
        if (!count) return;
        write(count);
        for (let i = 0; i < count; i++) write(block[i]);
        count = 0;
    }
    function emit(code) {
        pending |= code << nbits;
        nbits += bits;
        while (nbits >= 8) {
            block[count++] = pending & 255;
            if (count === 255) flush();
            pending >>>= 8;
            nbits -= 8;
        }
        // The decoder inserts its new dictionary entry one code later.
        if (next === 1 << bits && bits < 12) bits++;
    }
    write(depth);
    emit(clear);
    let chain = indices[0];
    for (let i = 1; i < indices.length; i++) {
        const key = chain * 256 + indices[i];
        const found = table.get(key);
        if (found !== undefined) {
            chain = found;
            continue;
        }
        emit(chain);
        if (next < 4096) table.set(key, next++);
        else {
            emit(clear);
            table.clear();
            bits = depth + 1;
            next = clear + 2;
        }
        chain = indices[i];
    }
    emit(chain);
    emit(clear + 1);
    if (nbits) block[count++] = pending;
    flush();
    write(0);
}

function cropGif(bytes, { x, y, w, h, width, height }, limit) {
    let offset = 0, size = 0;
    // Count every output byte for the size display, even past the upload cap.
    const out = new Uint8Array(limit);
    const write = (value) => { if (size < limit) out[size] = value; size++; };
    const word = (value) => { write(value); write(value >> 8); };
    const copy = (data) => { for (const byte of data) write(byte); };
    function read(length) {
        if (offset + length > bytes.length) throw new Error("Incomplete GIF");
        offset += length;
        return bytes.subarray(offset - length, offset);
    }
    const readByte = () => read(1)[0];
    const readWord = () => readByte() | readByte() << 8;
    function blocks() {
        const start = offset;
        let length;
        while ((length = readByte())) read(length);
        return bytes.subarray(start, offset);
    }
    const palette = (flags) => read(flags & 128 ? 6 << (flags & 7) : 0);
    read(6);
    const sourceWidth = readWord(), sourceHeight = readWord();
    if (x + w > sourceWidth || y + h > sourceHeight) throw new Error("Invalid GIF dimensions");
    copy([71, 73, 70, 56, 57, 97]); // GIF89a
    word(width);
    word(height);
    const screen = read(3);
    copy(screen);
    copy(palette(screen[0]));
    // Sample at output pixel centres. A frame's visible area is the half-open
    // range of samples falling inside it, even for partial animation updates.
    const edge = (n, span, output) => Math.min(output, Math.max(0, Math.ceil(n * output / span - .5)));
    let control = null, frames = 0;
    for (;;) {
        const marker = readByte();
        if (marker === 0x3b) break;
        if (marker === 0x21) {
            const label = readByte();
            const payload = blocks();
            if (label === 0xf9 && payload[0] === 4) control = payload;
            if (label === 0xff && /^(NETSCAPE2\.0|ANIMEXTS1\.0)$/.test(String.fromCharCode(...payload.subarray(1, 12)))) {
                copy([marker, label]);
                copy(payload);
            }
            continue;
        }
        if (marker !== 0x2c) throw new Error("Invalid GIF frame");
        frames++;
        const left = readWord() - x, top = readWord() - y;
        const fw = readWord(), fh = readWord(), flags = readByte();
        const colors = palette(flags), depth = readByte(), data = blocks();
        const l = edge(left, w, width), r = edge(left + fw, w, width);
        const t = edge(top, h, height), b = edge(top + fh, h, height);
        if (r <= l || b <= t) {
            // A frame outside the crop still occupies its original time slot.
            copy([0x21, 0xf9, 4, 5, control?.[2] || 0, control?.[3] || 0, 0, 0,
                0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 128, 0, 0, 0, 0, 0, 0, 2, 2, 68, 1, 0]);
        } else {
            if (fw * fh > 67108864 || depth > 8 || depth < 2) throw new Error("Unsupported GIF frame");
            const compressed = new Uint8Array(data.length);
            let len = 0;
            for (let i = 0; data[i]; i += data[i] + 1) {
                compressed.set(data.subarray(i + 1, i + 1 + data[i]), len);
                len += data[i];
            }
            const pixels = decodeIndices(compressed.subarray(0, len), depth, fw, fh, flags & 64);
            const output = new Uint8Array((r - l) * (b - t));
            let pos = 0;
            for (let j = t; j < b; j++) {
                const row = (Math.floor((j + .5) * h / height) - top) * fw;
                for (let i = l; i < r; i++) output[pos++] = pixels[row + Math.floor((i + .5) * w / width) - left];
            }
            if (control) {
                copy([0x21, 0xf9]);
                copy(control);
            }
            write(0x2c);
            word(l); word(t); word(r - l); word(b - t);
            write(flags & ~64); // Rows are already deinterlaced.
            copy(colors);
            compress(output, depth, write);
        }
        control = null;
    }
    if (!frames) throw new Error("No frames");
    write(0x3b);
    return { size, blob: size <= limit ? new Blob([out.subarray(0, size)], { type: "image/gif" }) : null };
}

if (typeof module !== "undefined") module.exports = { cropGif };
else self.onmessage = async ({ data }) => {
    try {
        self.postMessage(cropGif(new Uint8Array(await data.file.arrayBuffer()), data.rect, data.limit));
    } catch {
        self.postMessage({ error: "This GIF could not be cropped. Try exporting a smaller GIF." });
    }
};
