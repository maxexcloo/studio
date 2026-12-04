import zlib from "node:zlib";

/**
 * PNG text chunks, written without decoding the image: a text chunk goes before IEND, replacing
 * any earlier chunk with the same keyword (image-metadata.ts reads them).
 */

export const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function isPngTextType(type: string) {
  return type === "tEXt" || type === "zTXt" || type === "iTXt";
}

export function pngKeyword(data: Buffer) {
  const end = data.indexOf(0);
  return end > 0 ? data.toString("latin1", 0, end) : null;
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
  if (!Buffer.isBuffer(buffer) || !buffer.subarray(0, 8).equals(pngSignature)) return null;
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
      isPngTextType(type) && pngKeyword(buffer.subarray(offset + 8, end - 4)) === keyword;
    if (!replaced) parts.push(buffer.subarray(offset, end));
    offset = end;
  }
  return ended ? Buffer.concat(parts) : null;
}
