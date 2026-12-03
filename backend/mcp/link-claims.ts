import crypto from "node:crypto";

import type { McpLink } from "../persistence/mcp-ownership.ts";
import type { McpMedia } from "./media.js";

type ResultClaims = Omit<McpLink, "audience"> & {
  audience?: string;
  expires?: number;
  preview?: true;
};

export const shortPattern = /^([A-Za-z0-9]{10})(\.jpg)?$/;

export function createLinkClaims(
  media: Pick<McpMedia, "digest" | "key" | "own" | "publicUrl" | "rows">,
) {
  /** Result links are sealed (AES-256-GCM), so a shared link reveals no account or job ID. */
  const sealingKey = () => {
    return crypto.hkdfSync(
      "sha256",
      Buffer.from(String(media.key)),
      Buffer.alloc(0),
      // Part of every result link already shared: changing it would break them all.
      Buffer.from("heiss-mcp-result-link-v2"),
      32,
    );
  };
  const seal = (prefix: "v2" | "p2" | "u2", claims: object) => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(sealingKey()), iv, {
      authTagLength: 16,
    });
    const sealed = Buffer.concat([cipher.update(JSON.stringify(claims)), cipher.final()]);
    return `${prefix}.${iv.toString("base64url")}.${sealed.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}`;
  };
  /** The claims of a sealed link split at its dots, or a throw when anything about it is off. */
  const unseal = <T>([, iv, sealed, tag, extra]: string[]): T => {
    // Canonical base64url only: an altered character must never decode to the same bytes.
    const canonical = (part: string) =>
      Buffer.from(part, "base64url").toString("base64url") === part;
    if (extra !== undefined || !iv || !sealed || !tag || ![iv, sealed, tag].every(canonical))
      throw new Error("Invalid result link.");
    try {
      // A full 16-byte tag only: older Node accepts truncated tags, which are easier to forge.
      const tagBytes = Buffer.from(tag, "base64url");
      if (tagBytes.length !== 16) throw new Error("short tag");
      const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        Buffer.from(sealingKey()),
        Buffer.from(iv, "base64url"),
        { authTagLength: 16 },
      );
      decipher.setAuthTag(tagBytes);
      return JSON.parse(
        Buffer.concat([
          decipher.update(Buffer.from(sealed, "base64url")),
          decipher.final(),
        ]).toString(),
      );
    } catch {
      throw new Error("Invalid result link.");
    }
  };

  const claims = (token: string): ResultClaims => {
    const short = shortPattern.exec(String(token || ""));
    if (short) {
      const link = media.rows.link(short[1]);
      if (
        !link ||
        link.audience !== media.publicUrl ||
        (short[2] && (link.page || link.all || link.gallery || link.comparison || link.item)) ||
        (link.sheet && !short[2])
      )
        throw new Error("Invalid result link.");
      if (link.gallery) return { owner: link.owner, gallery: link.gallery };
      if (link.comparison) return { owner: link.owner, comparison: link.comparison };
      if (link.item) return { owner: link.owner, item: link.item };
      if (link.all) return { owner: link.owner, scope: link.scope, all: true };
      if (link.sheet) {
        for (const [jobId] of link.sheet) media.own(link.owner, jobId);
        return { owner: link.owner, sheet: link.sheet };
      }
      media.own(link.owner, link.jobId);
      return {
        owner: link.owner,
        jobId: link.jobId,
        ...(link.page ? { page: true } : {}),
        ...(link.index !== undefined ? { index: link.index } : {}),
        ...(short[2] ? { preview: true } : {}),
      };
    }
    const parts = String(token || "").split(".");
    let payload: ResultClaims;
    if (parts[0] === "v2" || parts[0] === "p2") payload = unseal<ResultClaims>(parts);
    else {
      // Links issued before sealing: a readable payload with its signature, and any expiry it carried.
      const [encoded, signature, extra] = parts;
      const expected = media.digest(encoded || "");
      if (
        extra ||
        !signature ||
        signature.length !== expected.length ||
        !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
      )
        throw new Error("Invalid result link.");
      payload = JSON.parse(Buffer.from(encoded, "base64url").toString());
      if (
        payload.expires !== undefined &&
        (!Number.isFinite(payload.expires) || payload.expires <= Date.now())
      )
        throw new Error("Invalid or expired result link.");
    }
    // A watch page (p2) carries no output index; an output link (v2) always does. Neither can stand in for the other.
    const page = parts[0] === "p2";
    if (
      payload.audience !== media.publicUrl ||
      page !== (payload.page === true) ||
      (!page &&
        (payload.index === undefined || !Number.isInteger(payload.index) || payload.index < 0))
    )
      throw new Error("Invalid result link.");
    media.own(payload.owner, payload.jobId);
    return payload;
  };

  return { claims, seal, unseal };
}
