/**
 * Library link resolvers (design §2.3, Resolve): a Civitai model or version link, or a Hugging
 * Face file or repository link, becomes the files it names, each with its download spec (or why
 * it can't be downloaded) and the metadata a catalogue entry needs.
 */
import path from "node:path";

import { isCivitaiHost } from "../../shared/civitai.ts";
import { civitaiJson, limitedBody } from "../civitai/access.js";
import { civitaiLink, versionResource } from "../civitai/import.js";
import { type HfFile, type HfRequest, hfFetch, hfRevision } from "../hf-access.ts";
import { civitaiAvailability } from "./availability.ts";
import { catalogueKinds } from "./catalogue.js";
import { civitaiOffers, hfOffers } from "./offers.ts";

export type CivitaiFile = {
  hashes?: { SHA256?: string };
  id?: number;
  metadata?: { fp?: string; size?: string };
  name: string;
  primary?: boolean;
  sizeKB?: number;
};
export type CivitaiModel = {
  description?: string;
  id?: number;
  mode?: string;
  modelVersions?: CivitaiVersion[];
  name?: string;
  nsfw?: boolean;
  nsfwLevel?: number;
  type?: string;
};
export type CivitaiVersion = {
  baseModel?: string;
  createdAt?: string;
  description?: string;
  files?: CivitaiFile[];
  id?: number;
  model?: CivitaiModel;
  modelId?: number;
  name?: string;
  publishedAt?: string;
  settings?: { strength?: unknown };
  trainedWords?: string[];
};
type CivitaiOptions = {
  familiesOf?: (base: string) => readonly string[];
  gguf?: boolean;
  json?: typeof civitaiJson;
  now?: number;
};
type HfPlacement = {
  tags?: readonly unknown[];
  card?: { instance_prompt?: unknown };
  header?: Record<string, unknown> | null;
};

const modelFolders = new Set(Object.keys(catalogueKinds));
/** Plain text from a Civitai description (HTML), for the catalogue. */
export function plainDescription(html: unknown, limit = 10000) {
  if (typeof html !== "string") return "";
  return html
    .replace(/<(br|\/p|\/li|\/h\d)\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, limit);
}

/** Whether Civitai marks a model NSFW, or true when it says nothing (never assumed safe). */
export function civitaiUncensored(model: Pick<CivitaiModel, "nsfw" | "nsfwLevel"> = {}) {
  if (typeof model?.nsfw === "boolean" && model.nsfw) return true;
  if (typeof model?.nsfwLevel === "number" && Number.isFinite(model.nsfwLevel))
    return (model.nsfwLevel & ~3) !== 0;
  if (typeof model?.nsfw === "boolean") return model.nsfw;
  return true;
}

/** Both Civitai links for one version. */
export function civitaiLinks(modelId?: number, versionId?: number) {
  const query = versionId ? `?modelVersionId=${versionId}` : "";
  return {
    civitaiCom: `https://civitai.com/models/${modelId}${query}`,
    civitaiRed: `https://civitai.red/models/${modelId}${query}`,
  };
}

/** Which kind of link this is, without fetching anything. */
export function detectLink(value: unknown) {
  let url;
  try {
    url = new URL(String(value || "").trim());
  } catch {
    throw new Error("Paste a Civitai or Hugging Face link.");
  }
  if (isCivitaiHost(url.hostname)) {
    if (url.pathname.startsWith("/images/")) return "civitai-image";
    if (url.pathname.startsWith("/models/")) return "civitai-model";
    throw new Error("Use a Civitai image or model link.");
  }
  if (url.hostname === "huggingface.co" || url.hostname === "www.huggingface.co") {
    const operation = url.pathname.split("/").filter(Boolean)[2];
    return ["blob", "resolve"].includes(operation) ? "hf-file" : "hf-repo";
  }
  throw new Error("Paste a link from civitai.com, civitai.red or huggingface.co.");
}

const roleOf = (folder: string) => catalogueKinds[folder as keyof typeof catalogueKinds] || "model";

/**
 * A Civitai model or version link: the version's primary file as one resource, the catalogue
 * patch for a LoRA, a free version to suggest when this one is paid or in early access, and the
 * model's other versions and files that fit (library/offers.ts). `familiesOf(baseModel)` gives
 * family ids; `gguf` says whether the worker has the GGUF loader.
 */
export async function resolveCivitaiModel(
  value: unknown,
  {
    json = civitaiJson,
    now = Date.now(),
    familiesOf = () => [],
    gguf = false,
  }: CivitaiOptions = {},
) {
  const { id, versionId } = civitaiLink(value, "models");
  const model: CivitaiModel | null = await json(`models/${id}`);
  if (!model || Number(model.id) !== id) throw new Error("That Civitai model is unavailable.");
  const versions = Array.isArray(model.modelVersions) ? model.modelVersions : [];
  const chosenId = versionId || versions[0]?.id;
  if (!chosenId) throw new Error("This model has no available versions.");
  const fetched: CivitaiVersion | null = await json(`model-versions/${chosenId}`);
  if (Number(fetched?.modelId ?? id) !== id)
    throw new Error("That version belongs to another model. Check the link.");
  const version = {
    ...fetched,
    modelId: id,
    model: {
      ...fetched?.model,
      name: fetched?.model?.name || model.name,
      type: fetched?.model?.type || model.type,
      mode: model.mode ?? fetched?.model?.mode,
      nsfw: model.nsfw ?? fetched?.model?.nsfw,
    },
  };
  const resource = versionResource(version, null, { now });
  let freeAlternative;
  if (resource.unavailable && ["paid", "early-access"].includes(resource.unavailable.reason)) {
    const free = versions.find(
      (candidate) =>
        candidate.id !== version.id &&
        civitaiAvailability({ ...candidate, model: version.model }, null, { now }).available,
    );
    if (free)
      freeAlternative = {
        versionId: free.id,
        name: String(free.name || free.id),
        url: civitaiLinks(id, free.id).civitaiCom,
      };
  }
  const folder = resource.folder;
  const file = (version.files || []).find((item) => item.name === resource.file);
  const strength =
    version.settings && typeof version.settings === "object"
      ? Number(version.settings.strength)
      : NaN;
  const uncensored = civitaiUncensored(model);
  const entry =
    folder === "loras" && resource.file
      ? {
          title: String(model.name || resource.name).slice(0, 300),
          version: String(version.name || "").slice(0, 200),
          baseModel: String(version.baseModel || "").slice(0, 100),
          triggers: resource.trainedWords,
          ...(Number.isFinite(strength) && strength >= -5 && strength <= 5
            ? { strength: { default: strength } }
            : {}),
          description: [plainDescription(model.description), plainDescription(version.description)]
            .filter(Boolean)
            .join("\n\n"),
          links: civitaiLinks(id, version.id),
          uncensored,
          ...(resource.sha256 ? { sha256: resource.sha256 } : {}),
          ...(resource.bytes ? { bytes: resource.bytes } : {}),
          source: {
            provider: "civitai",
            modelId: id,
            versionId: version.id,
            ...(file?.id ? { fileId: file.id } : {}),
          },
        }
      : null;
  return {
    title: String(model.name || resource.name),
    version: resource.version,
    baseModel: resource.baseModel,
    type: resource.type,
    uncensored,
    links: civitaiLinks(id, version.id),
    // A checkpoint's page, for its drafted profile and guide (profile/drafts.js).
    sourceText:
      folder === "loras"
        ? ""
        : [
            plainDescription(model.description),
            plainDescription(version.description),
            resource.trainedWords?.length
              ? `Trigger words: ${resource.trainedWords.join(", ")}`
              : "",
          ]
            .filter(Boolean)
            .join("\n\n")
            .slice(0, 12000),
    offers: civitaiOffers({ model, version, familiesOf, gguf, now }),
    resources: [
      {
        role: roleOf(folder),
        name: String(model.name || resource.name),
        version: resource.version,
        want: {
          file: resource.file,
          folder,
          sha256: resource.sha256,
          bytes: resource.bytes,
          source: {
            provider: "civitai",
            modelId: id,
            versionId: version.id,
            ...(file?.id ? { fileId: file.id } : {}),
            url: civitaiLinks(id, version.id).civitaiCom,
          },
        },
        supported: Boolean(resource.spec),
        spec: resource.spec,
        note: resource.note,
        ...(resource.unavailable
          ? {
              unavailable: {
                ...resource.unavailable,
                ...(freeAlternative ? { freeAlternative } : {}),
              },
            }
          : {}),
      },
    ],
    entry,
  };
}

// Tensor names only an adapter carries: kohya (lora_up/lora_down), PEFT (lora_A/lora_B), LyCORIS.
const adapterTensor =
  /(^|[._])(lora_(up|down|a|b)|lora\.(up|down)|lokr_w[12]|hada_w[12]|oft_blocks)([._]|$)/i;

/**
 * Where a Hugging Face file most likely belongs, and whether that is only a guess. The file decides
 * before its repository: its safetensors `header` (adapter tensors or none), then its name and
 * folder. A repository's LoRA tags place only files that neither tells apart, since a repository
 * such as PrunaAI/P-H3-Image-Comfy tags itself `lora` for the one adapter beside its full model.
 */
export function hfFolder(
  filePath: string,
  { tags = [], card = {}, header = null }: HfPlacement = {},
) {
  const name = filePath.toLowerCase();
  const tensors = header ? Object.keys(header).filter((key) => key !== "__metadata__") : [];
  const adapter = tensors.length ? tensors.some((key) => adapterTensor.test(key)) : null;
  if (adapter || (adapter === null && /(^|[/_.-])loras?([/_.-]|$)/.test(name)))
    return { folder: "loras", guessed: false };
  if (/clip[_-]?vision|siglip/.test(name)) return { folder: "clip_vision", guessed: false };
  if (/(^|[/_.-])vae([/_.-]|$)|^ae\.safetensors$|[/]ae\.safetensors$/.test(name))
    return { folder: "vae", guessed: false };
  if (
    /text[_-]?encoders?|(^|[/_.-])(t5|umt5|t5xxl|clip_[lg]|gemma|qwen[^/]*vl)([/_.-]|$)/.test(name)
  )
    return { folder: "text_encoders", guessed: false };
  if (/(^|[/_.-])(unet|transformer|diffusion[_-]?models?)([/_.-]|$)/.test(name))
    return { folder: "diffusion_models", guessed: false };
  const loraRepo =
    tags.some((tag) => /^lora$|^base_model:adapter:/i.test(String(tag))) ||
    typeof card.instance_prompt === "string";
  if (adapter === null && loraRepo) return { folder: "loras", guessed: false };
  return { folder: "diffusion_models", guessed: true };
}

const maxHeaderBytes = 32 * 1024 * 1024;

/** A Hugging Face file's safetensors header, read with two range requests, or null. */
async function hfHeader(url: string, request: HfRequest): Promise<Record<string, unknown> | null> {
  const read = async (start: number, end: number) => {
    const response = await request(url, {
      headers: { range: `bytes=${start}-${end}` },
      signal: AbortSignal.timeout(30000),
    });
    // Anything but a partial answer would be the whole file.
    if (response.status !== 206) {
      await response.body?.cancel();
      return null;
    }
    return limitedBody(response, end - start + 1);
  };
  try {
    const prefix = await read(0, 7);
    if (prefix?.length !== 8) return null;
    const size = Number(prefix.readBigUInt64LE(0));
    if (!size || size > maxHeaderBytes) return null;
    const body = await read(8, 7 + size);
    const header = body ? JSON.parse(body.toString()) : null;
    return header && typeof header === "object" && !Array.isArray(header) ? header : null;
  } catch {
    return null;
  }
}

// At most this many headers per repository, a few at a time; the rest keep their name's folder.
const maxHeaders = 24;
const headerConcurrency = 4;

/** A Hugging Face link split into owner, repo, revision and (for a file) its path. */
export function parseHfLink(value: unknown) {
  let url;
  try {
    url = new URL(String(value || "").trim());
  } catch {
    throw new Error("Paste a Hugging Face link.");
  }
  if (
    url.protocol !== "https:" ||
    !["huggingface.co", "www.huggingface.co"].includes(url.hostname) ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    [...url.searchParams.keys()].some((key) => key !== "download")
  )
    throw new Error("Use a Hugging Face link without credentials.");
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts.some((part) => part === "." || part === ".." || /[\\\x00-\x1f]/.test(part)))
    throw new Error("That Hugging Face link has an invalid path.");
  const [owner, repo, operation, revision, ...rest] = parts;
  if (!owner || !repo || ["datasets", "spaces", "api", "docs", "models"].includes(owner))
    throw new Error("Use a Hugging Face model link.");
  if (operation && !["blob", "resolve", "tree"].includes(operation))
    throw new Error("Use a Hugging Face model, folder or file link.");
  if (operation && !revision) throw new Error("That Hugging Face link has no revision.");
  const filePath = ["blob", "resolve"].includes(operation) ? rest.join("/") : "";
  if (["blob", "resolve"].includes(operation) && !filePath)
    throw new Error("Choose a specific Hugging Face model file.");
  return {
    owner,
    repo,
    revision: revision || "main",
    filePath,
    folder: operation === "tree" ? rest.join("/") : "",
  };
}

/**
 * A Hugging Face file link imports that file; a repository (or folder) link lists its SafeTensors
 * and GGUF files, each optional unless there is only one. Gated repositories use the saved token.
 */
export async function resolveHuggingFace(
  value: unknown,
  { request = hfFetch, gguf = false }: { request?: HfRequest; gguf?: boolean } = {},
) {
  const link = parseHfLink(value);
  const { owner, repo } = link;
  const metadata = await hfRevision(`${owner}/${repo}`, link.revision, { request });
  const revision = metadata.sha;
  if (!revision || !/^[a-f0-9]{40}$/i.test(revision))
    throw new Error("Hugging Face didn't return an exact revision.");
  const tags = Array.isArray(metadata.tags) ? metadata.tags.map(String) : [];
  const card = metadata.cardData && typeof metadata.cardData === "object" ? metadata.cardData : {};
  const baseModel = String(
    Array.isArray(card.base_model) ? card.base_model[0] || "" : card.base_model || "",
  ).slice(0, 200);
  const siblings = (Array.isArray(metadata.siblings) ? metadata.siblings : []).filter(
    (item) => typeof item?.rfilename === "string" && /\.(safetensors|gguf)$/i.test(item.rfilename),
  );
  const files = link.filePath
    ? siblings.filter((item) => item.rfilename === link.filePath)
    : siblings
        .filter((item) => !link.folder || item.rfilename.startsWith(`${link.folder}/`))
        .slice(0, 200);
  if (link.filePath && !files.length)
    throw new Error(
      /\.(safetensors|gguf)$/i.test(link.filePath)
        ? "That file isn't in this repository revision."
        : "Choose a SafeTensors or GGUF file.",
    );
  if (!files.length) throw new Error("This repository has no SafeTensors or GGUF files.");
  const uncensored = tags.includes("not-for-all-audiences") ? true : null;
  const repoUrl = `https://huggingface.co/${owner}/${repo}`;
  const fileUrl = (item: HfFile) =>
    `${repoUrl}/resolve/${revision}/${item.rfilename.split("/").map(encodeURIComponent).join("/")}`;
  // Files whose name doesn't place them are placed by their header.
  const unplaced = files
    .filter((item) => /\.safetensors$/i.test(item.rfilename) && hfFolder(item.rfilename).guessed)
    .slice(0, maxHeaders);
  const headers = new Map<HfFile, Awaited<ReturnType<typeof hfHeader>>>();
  for (let at = 0; at < unplaced.length; at += headerConcurrency)
    await Promise.all(
      unplaced
        .slice(at, at + headerConcurrency)
        .map(async (item) => headers.set(item, await hfHeader(fileUrl(item), request))),
    );
  const resources = files.map((item) => {
    const file = path.posix.basename(item.rfilename);
    const hash = item.lfs?.sha256 || "";
    const sha256 = /^[a-f0-9]{64}$/i.test(hash) ? hash.toLowerCase() : "";
    const bytes = Number(item.lfs?.size || item.size || 0);
    const { folder, guessed } = hfFolder(item.rfilename, {
      tags,
      card,
      header: headers.get(item),
    });
    const url = fileUrl(item);
    const spec =
      sha256 && modelFolders.has(folder)
        ? {
            id: `hf:${owner}/${repo}:${revision}:${item.rfilename}`,
            file,
            folder,
            label: file,
            url,
            sha256,
            bytes,
            baseModel,
            sourceUrl: `${repoUrl}/blob/${revision}/${item.rfilename}`,
          }
        : null;
    return {
      role: roleOf(folder),
      name: file,
      version: revision.slice(0, 7),
      want: {
        file,
        folder,
        sha256,
        bytes,
        source: {
          provider: "hf",
          repo: `${owner}/${repo}`,
          revision: revision,
          path: item.rfilename,
          url: `${repoUrl}/blob/${revision}/${item.rfilename}`,
        },
      },
      supported: Boolean(spec),
      spec,
      folderGuessed: guessed,
      optional: !link.filePath && files.length > 1,
      note: spec ? "" : "Hugging Face publishes no SHA-256 for this file.",
      ...(spec
        ? {}
        : {
            unavailable: {
              reason: "no-checksum" as const,
              note: "Hugging Face publishes no SHA-256 for this file.",
            },
          }),
    };
  });
  // A file link offers the same model's other precisions and formats from the repository.
  const offers =
    link.filePath && resources[0]
      ? hfOffers({
          siblings,
          chosenPath: link.filePath,
          repo: `${owner}/${repo}`,
          revision: revision,
          folder: resources[0].want.folder,
          gguf,
        })
      : [];
  const instance =
    typeof card.instance_prompt === "string"
      ? card.instance_prompt
          .split(",")
          .map((word) => word.trim())
          .filter(Boolean)
          .slice(0, 6)
      : [];
  return {
    title: `${owner}/${repo}`,
    version: revision.slice(0, 7),
    baseModel,
    type: resources.length === 1 ? resources[0].role : "repository",
    uncensored,
    sourceText: [
      typeof card.description === "string" ? plainDescription(card.description) : "",
      baseModel ? `Base model: ${baseModel}` : "",
      tags.length ? `Tags: ${tags.slice(0, 30).join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("\n\n")
      .slice(0, 12000),
    links: { hf: link.filePath ? `${repoUrl}/blob/${revision}/${link.filePath}` : repoUrl },
    gated: Boolean(metadata.gated),
    resources,
    offers,
    /** A LoRA file's catalogue patch, built per resource when it is written. */
    entryFor: (resource: (typeof resources)[number]) =>
      resource.want.folder !== "loras"
        ? null
        : {
            title: `${repo}${resources.length > 1 ? ` · ${resource.want.file}` : ""}`.slice(0, 300),
            version: revision.slice(0, 7),
            baseModel,
            ...(instance.length ? { triggers: instance } : {}),
            description: plainDescription(
              typeof card.description === "string" ? card.description : "",
            ),
            links: { hf: resource.want.source.url },
            uncensored: uncensored ?? true,
            ...(resource.want.sha256 ? { sha256: resource.want.sha256 } : {}),
            ...(resource.want.bytes ? { bytes: resource.want.bytes } : {}),
            source: {
              provider: "hf",
              repo: `${owner}/${repo}`,
              revision: revision,
              path: resource.want.source.path,
            },
          },
  };
}
