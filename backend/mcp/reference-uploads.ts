import crypto from "node:crypto";
import path from "node:path";

import sharp, { type Metadata } from "sharp";

import type { mcpOwnership } from "../persistence/mcp-ownership.ts";
import type { saveUpload } from "../reference/references.ts";
import type { McpCredential } from "./studio-requests.ts";

type UploadClaims = {
  audience: string;
  owner: string;
  nonce: string;
  expires: number;
  reference: string;
};
type Upload = { buffer: Buffer; name: string };
type UploadResult = { ok?: boolean; asset: Awaited<ReturnType<typeof saveUpload>>["asset"] };
type UploadMedia = {
  publicUrl: string;
  rows: Pick<ReturnType<typeof mcpOwnership>, "setUpload" | "upload">;
  links: {
    seal(prefix: "u2", claims: UploadClaims): string;
    unseal(parts: string[]): UploadClaims;
  };
  request(
    method: "POST",
    route: "/api/reference-assets/upload",
    body: { upload: Upload & { mime: string } },
    owner: string,
    options: { credential?: McpCredential },
  ): Promise<UploadResult>;
  adopt(owner: string, scope: string, resources: { assets: string[] }): void;
};

export const maxUploadMegabytes = 20;
export const maxUploadBytes = maxUploadMegabytes * 1_000_000;
export const maxUploadBase64 = maxUploadBytes * 1.4;
export const uploadLinkMinutes = 15;
export const uploadResultPrefix = "upload:";

export const attachmentInstructions =
  "When the user asks to use a chat attachment, search with uploads: true, kind: image, and the exact filename if known. Omit query if the filename is unknown or the filename search misses. Use a confirmed match in reference_asset_ids. If missing or ambiguous, give the user an upload_link and wait for their upload before generating.";
const tooLarge = `Reference images must be at most ${maxUploadMegabytes} MB.`;
const uploadReferencePattern = /^upload-link:[A-Za-z0-9_-]{16}$/;
const uploadLinkMs = uploadLinkMinutes * 60 * 1000;

// An upload link's reference row holds its asset id once used: "" while open, this while saving.
const saving = "saving";

export class McpReferenceUploads {
  #media: UploadMedia;

  constructor(media: UploadMedia) {
    this.#media = media;
  }

  /**
   * A one-time upload page's link (UploadLink) for the owner and the reference its image becomes:
   * sealed like a result link, it takes one image within uploadLinkMs. The reference's row keeps
   * the link open across restarts.
   */
  link(owner: string) {
    const expires = Date.now() + uploadLinkMs;
    const reference = `upload-link:${crypto.randomBytes(12).toString("base64url")}`;
    this.#media.rows.setUpload(reference, "");
    const token = this.#media.links.seal("u2", {
      audience: this.#media.publicUrl,
      owner,
      nonce: crypto.randomBytes(16).toString("base64url"),
      expires,
      reference,
    });
    return { url: `${this.#media.publicUrl}/mcp/results/upload/${token}`, expires, reference };
  }
  /** An open upload link's claims, or a throw once it is used, expired, altered or for another studio. */
  claims(token: string) {
    const parts = String(token || "").split(".");
    if (parts[0] !== "u2") throw new Error("Invalid upload link.");
    const claims = this.#media.links.unseal(parts);
    if (
      claims.audience !== this.#media.publicUrl ||
      !(claims.expires > Date.now()) ||
      !this.isOpen(claims)
    )
      throw new Error("Invalid upload link.");
    return claims;
  }
  isOpen({ reference }: Pick<UploadClaims, "reference">) {
    return this.#media.rows.upload(reference) === "";
  }
  /** Saves the page's image as the link owner's upload and closes the link; a failed save leaves it open. */
  async redeem(claims: UploadClaims, file: Upload, credential?: McpCredential) {
    if (!this.isOpen(claims)) throw new Error("Invalid upload link.");
    this.#media.rows.setUpload(claims.reference, saving);
    try {
      const { asset } = await this.store(claims.owner, file.buffer, file.name, { credential });
      this.#media.rows.setUpload(claims.reference, asset.id);
      return asset;
    } catch (error) {
      this.#media.rows.setUpload(claims.reference, "");
      throw error;
    }
  }
  /** A reference_asset_id, with an upload link's reference resolved to the asset its image became. */
  resolve(id: string) {
    if (!uploadReferencePattern.test(id)) return id;
    const asset = this.#media.rows.upload(id);
    if (asset && asset !== saving) return asset;
    throw new Error(
      "The user hasn't uploaded the image through its upload link yet. Ask them to, then call again; if the link has expired, call upload_link for a new one.",
    );
  }
  async fromBase64(owner: string, base64: string, filename = "reference.png") {
    if (base64.length > maxUploadBase64) throw new Error(tooLarge);
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64))
      throw new Error(`That isn't a base64 PNG, JPEG or WebP image. ${attachmentInstructions}`);
    return this.store(owner, Buffer.from(base64, "base64"), filename, {
      advice: ` For a Studio result, call reuse with mode reference and its ref. ${attachmentInstructions}`,
    });
  }
  /**
   * Saves an image as the owner's Studio upload through the studio's own upload route, so the
   * owner's tools take its reference. A HEIC photo becomes a JPEG when sharp can read it.
   */
  async store(
    owner: string,
    content: Buffer,
    filename: string,
    { credential, advice = "" }: { credential?: McpCredential; advice?: string } = {},
  ) {
    if (content.length > maxUploadBytes) throw new Error(tooLarge);
    let metadata: Partial<Metadata> = {};
    try {
      if (content.length)
        metadata = await sharp(content, { limitInputPixels: 80000000 }).metadata();
    } catch {
      /* Not an image. */
    }
    if (metadata.format === "heif")
      try {
        content = await sharp(content, { limitInputPixels: 80000000 })
          .rotate()
          .jpeg({ quality: 92 })
          .toBuffer();
        metadata = await sharp(content).metadata();
        filename = `${path.basename(filename).replace(/\.[a-z0-9]+$/i, "")}.jpg`;
      } catch {
        throw new Error("Studio can't read this HEIC photo. Choose a PNG, JPEG or WebP image.");
      }
    if (!["png", "jpeg", "webp"].includes(metadata.format ?? ""))
      throw new Error(`That isn't a PNG, JPEG or WebP image.${advice}`);
    // A chat model without the image's bytes tends to send a made-up few-pixel image, which a model's encoder rejects.
    if (Math.min(Number(metadata.width), Number(metadata.height)) < 32)
      throw new Error(`This image is only a few pixels, so it is not the real picture.${advice}`);
    const upload = {
      buffer: content,
      name: path.basename(filename),
      mime: `image/${metadata.format}`,
    };
    const result = await this.#media.request(
      "POST",
      "/api/reference-assets/upload",
      { upload },
      owner,
      { credential },
    );
    if (!result.asset?.id) throw new Error("Studio could not accept this reference image.");
    this.#media.adopt(owner, "", { assets: [result.asset.id] });
    return result;
  }
}
