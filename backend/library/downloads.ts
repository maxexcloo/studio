import { isCivitaiHost } from "../../shared/civitai.ts";
import { civitaiJson } from "../civitai/access.js";
import {
  civitaiFileSpec,
  civitaiLink,
  civitaiModelFiles,
  versionResource,
} from "../civitai/import.js";
import { hfFetch, hfRevision } from "../hf-access.ts";
import { loraCatalogue } from "../lora/info.ts";
import { downloadState, existingCopy, startDownload } from "../model/downloads.js";
import { refreshWorkerModels, workerInventory, workerModelFile } from "../worker-models.ts";
import { type DownloadFile, type DownloadVersion, civitaiAvailability } from "./availability.ts";

type CatalogueEntry = {
  file: string;
  folder: string;
  sha256?: string;
  links?: { hf?: string; civitaiCom?: string; civitaiRed?: string };
};
type DownloadSpec = {
  id: string;
  file: string;
  folder: string;
  sha256: string;
  url: string;
  label?: string;
  bytes?: number;
};
type Sources = { json?: typeof civitaiJson; request?: typeof hfFetch };
type CivitaiFile = DownloadFile & { name: string };
type CivitaiModelSummary = { name?: string; type?: string; mode?: string };
type CivitaiVersion = DownloadVersion & {
  modelId?: number | string;
  model?: CivitaiModelSummary | null;
};
type CivitaiModel = CivitaiModelSummary & { id: number; modelVersions?: CivitaiVersion[] };

/** Download only the provider file the catalogue names, under its catalogue filename. */
export function catalogueInstallSource(entry?: CatalogueEntry | null) {
  if (entry?.folder !== "loras" || !entry.file || entry.file !== entry.file.split("/").at(-1))
    return "";
  if (entry.links?.hf) return entry.links.hf;
  const link = entry.links?.civitaiCom || entry.links?.civitaiRed;
  if (!link) return "";
  try {
    return civitaiLink(link, "models").versionId ? link : "";
  } catch {
    return "";
  }
}

export async function resolveCatalogueInstall(
  entry: CatalogueEntry,
  { json, request }: Sources = {},
) {
  const url = catalogueInstallSource(entry);
  if (!url)
    throw new Error("This LoRA has no recorded file to install. Import its source link first.");
  const spec = await resolveModelLink(url, entry.folder, { json, request, exact: entry });
  if (spec.folder !== entry.folder || (entry.sha256 && entry.sha256 !== spec.sha256))
    throw new Error(
      "The source file no longer matches the catalogue. Check its source before installing.",
    );
  return { ...spec, file: entry.file };
}

// Provider download specs live in the catalogue's provider layer (library/catalogue.js).
export function libraryDownload(id: string): DownloadSpec | null {
  return loraCatalogue().download(id);
}

const directories = new Set([
  "checkpoints",
  "clip_vision",
  "diffusion_models",
  "loras",
  "text_encoders",
  "vae",
]);

export async function resolveModelLink(
  value: unknown,
  directory = "loras",
  { json = civitaiJson, request = hfFetch, exact }: Sources & { exact?: CatalogueEntry } = {},
): Promise<DownloadSpec> {
  let url;
  try {
    url = new URL(String(value || "").trim());
  } catch {
    throw new Error("Paste a Civitai model or Hugging Face file link.");
  }
  if (isCivitaiHost(url.hostname)) {
    const { id, versionId } = civitaiLink(value, "models");
    let version: CivitaiVersion | undefined;
    if (versionId) version = await json(`model-versions/${versionId}`);
    else {
      const model: CivitaiModel = await json(`models/${id}`);
      const first = model.modelVersions?.[0];
      if (first)
        version = { ...first, modelId: model.id, model: { name: model.name, type: model.type } };
    }
    if (!version) throw new Error("This model has no available versions.");
    if (Number(version.modelId) !== id)
      throw new Error("That version belongs to another model. Check the link.");
    if (exact) {
      const files: CivitaiFile[] = civitaiModelFiles(version);
      const file = exact.sha256
        ? files.find((file) => file.hashes?.SHA256?.toLowerCase() === exact.sha256)
        : files.find((file) => file.name === exact.file) || (files.length === 1 ? files[0] : null);
      if (!file) throw new Error("The catalogue file was not found in that Civitai version.");
      const spec = civitaiFileSpec(version, file);
      if (!spec) {
        const access = civitaiAvailability(version, file);
        throw new Error(
          access.available ? "Civitai publishes no SHA-256 for this file." : access.note,
        );
      }
      return spec;
    }
    const resource = versionResource(version);
    if (!resource.spec) throw new Error(resource.note);
    return resource.spec;
  }
  if (!directories.has(directory)) throw new Error("Choose a supported model folder.");
  if (
    url.protocol !== "https:" ||
    url.hostname !== "huggingface.co" ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("Use a Civitai model or Hugging Face file link without credentials.");
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const [owner, repo, operation, revision, ...fileParts] = parts;
  if (
    !owner ||
    !repo ||
    !["blob", "resolve"].includes(operation) ||
    !revision ||
    !fileParts.length ||
    parts.some((part) => !part || part === "." || part === ".." || /[\\\x00-\x1f]/.test(part))
  )
    throw new Error("Choose a specific Hugging Face model file.");
  const filePath = fileParts.join("/");
  const file = fileParts.at(-1);
  if (!file || !/\.(safetensors|gguf)$/i.test(file))
    throw new Error("Choose a SafeTensors or GGUF file.");
  const metadata = await hfRevision(`${owner}/${repo}`, revision, { request });
  const entry = metadata.siblings?.find((item) => item.rfilename === filePath);
  const sha256 = entry?.lfs?.sha256;
  if (!sha256 || !/^[a-f0-9]{64}$/i.test(sha256) || !/^[a-f0-9]{40}$/i.test(metadata.sha || ""))
    throw new Error("This file has no verifiable model checksum.");
  return {
    id: `hf:${owner}/${repo}:${metadata.sha}:${filePath}`,
    file,
    folder: directory,
    label: file,
    url: `https://huggingface.co/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/resolve/${metadata.sha}/${fileParts.map(encodeURIComponent).join("/")}`,
    sha256: sha256.toLowerCase(),
    bytes: Number(entry?.lfs?.size || entry?.size || 0),
  };
}

export function libraryDownloadAccess() {
  const available = workerInventory().writable;
  return {
    available,
    note: available
      ? "Downloads enter the worker's model library."
      : "Connect a writable Studio worker model library before downloading.",
  };
}

export async function startLibraryDownload(spec: DownloadSpec) {
  await refreshWorkerModels({ force: true });
  if (!/^[a-f0-9]{64}$/i.test(spec.sha256 || ""))
    throw new Error("This model has no valid provider SHA-256 checksum. Preview its source again.");
  if (!libraryDownloadAccess().available) throw new Error(libraryDownloadAccess().note);
  {
    const file = existingCopy(spec);
    if (file) {
      const digest = (await workerModelFile(spec, "hash")).sha256;
      if (digest !== spec.sha256)
        throw new Error(
          "A different model already uses this filename. Keep it and choose another file.",
        );
    }
    const state = downloadState();
    const running = [state.active, ...state.queued].find(
      (item) => item?.folder === spec.folder && item.file === spec.file,
    );
    if (running && running.id !== spec.id)
      throw new Error("A different download already uses this filename.");
  }
  loraCatalogue().rememberDownload(spec);
  return startDownload(spec);
}
