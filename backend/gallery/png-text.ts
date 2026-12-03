import zlib from "node:zlib";

/**
 * PNG text chunks, written without decoding the image: a text chunk goes before IEND, replacing
 * any earlier chunk with the same keyword (image-metadata.ts reads them).
 */

const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function isPng(buffer: unknown): buffer is Buffer {
  return Buffer.isBuffer(buffer) && buffer.length >= 8 && buffer.subarray(0, 8).equals(signature);
}

/** A text chunk's keyword and value, or null when it is not one this can read. */
function decodeText(type: string, data: Buffer) {
  const zero = data.indexOf(0);
  if (zero < 1) return null;
  const keyword = data.subarray(0, zero).toString("latin1");
  try {
    if (type === "tEXt") return { keyword, value: data.subarray(zero + 1).toString("latin1") };
    if (type === "zTXt")
      return { keyword, value: zlib.inflateSync(data.subarray(zero + 2)).toString("latin1") };
    if (type === "iTXt") {
      const compressed = data[zero + 1] === 1;
      // Language tag and translated keyword, each ended by a zero byte.
      const languageEnd = data.indexOf(0, zero + 3);
      const translatedEnd = languageEnd < 0 ? -1 : data.indexOf(0, languageEnd + 1);
      if (translatedEnd < 0) return null;
      const body = data.subarray(translatedEnd + 1);
      return { keyword, value: (compressed ? zlib.inflateSync(body) : body).toString("utf8") };
    }
  } catch {
    return null;
  }
  return null;
}

function chunk(type: string, data: Buffer) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(data, zlib.crc32(head.subarray(4, 8))), 0);
  return Buffer.concat([head, data, crc]);
}

/** Plain tEXt when the value is Latin-1, otherwise uncompressed UTF-8 iTXt (as Pillow does). */
function textChunk(keyword: string, value: string) {
  const latin = /^[\u0000-ÿ]*$/.test(value);
  if (latin)
    return chunk(
      "tEXt",
      Buffer.concat([
        Buffer.from(keyword, "latin1"),
        Buffer.from([0]),
        Buffer.from(value, "latin1"),
      ]),
    );
  return chunk(
    "iTXt",
    Buffer.concat([
      Buffer.from(keyword, "latin1"),
      Buffer.from([0, 0, 0, 0, 0]),
      Buffer.from(value, "utf8"),
    ]),
  );
}

/**
 * The same PNG with `keyword` set to `value`: any earlier text chunk with that
 * keyword goes, and the new one sits just before IEND. Null for a non-PNG or a
 * PNG this cannot walk safely.
 */
export function withPngText(buffer: unknown, keyword: string, value: string) {
  if (!isPng(buffer)) return null;
  const parts = [buffer.subarray(0, 8)];
  let offset = 8;
  let ended = false;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("latin1", offset + 4, offset + 8);
    const end = offset + 12 + length;
    if (end > buffer.length) return null;
    if (type === "IEND") {
      parts.push(textChunk(keyword, value), buffer.subarray(offset, end));
      ended = true;
      break;
    }
    const replaced =
      (type === "tEXt" || type === "zTXt" || type === "iTXt") &&
      decodeText(type, buffer.subarray(offset + 8, offset + 8 + length))?.keyword === keyword;
    if (!replaced) parts.push(buffer.subarray(offset, end));
    offset = end;
  }
  return ended ? Buffer.concat(parts) : null;
}
