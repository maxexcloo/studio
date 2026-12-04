import {
  modelLibraryWorker,
  noWorkerMessage,
  normalizeWorkerUrl,
  workerTokenHeader,
} from "../runtime/workers.ts";

type InventoryFile = {
  path: string;
  size: number;
  mtimeMs: number;
  fingerprint: string;
  rank?: number;
};

type PausedTransfer = {
  id: string;
  file: string;
  folder: string;
  label: string;
  status: "paused";
  receivedBytes: number;
  totalBytes: number;
};

type Inventory = {
  files: InventoryFile[];
  paused: PausedTransfer[];
  space: Record<string, { free: number; disk: string }>;
  writable: boolean;
};

type ModelFile = {
  folder: string;
  file: string;
  sha256?: string;
  workerUrl?: string;
};

type TransferNote = {
  id?: string;
  label?: string;
  etag?: string;
  lastModified?: string;
  source?: string;
  sha256?: string;
  totalBytes?: number;
  exact?: boolean;
};

type FileState = {
  size: number;
  partialBytes: number;
  note?: TransferNote;
  fetching?: boolean;
  error?: string;
  mtimeMs?: number;
};

type FileOperations = {
  stat: FileState;
  hash: FileState & { fingerprint?: string; sha256?: string };
  discard: object;
  remove: { removed: boolean };
  cancel: object;
  fetch: { already?: true; fetching?: true };
};

type ConversionNote = { profile?: string; by?: string };
type ConversionRequest =
  | { action: "status" | "cancel" }
  | { action: "clear"; name: string }
  | {
      action: "start";
      name: string;
      url: string;
      size: number;
      sha256: string;
      dualGpu: boolean;
      tokens: { civitai: string; hf: string };
      note: ConversionNote;
    };

type Conversion = {
  name: string;
  status: "running" | "done" | "failed" | "stopped";
  stage: "base" | "download" | "verify" | "check" | "map" | "convert" | "install";
  bytes: number;
  totalBytes: number;
  error: string;
  note: ConversionNote;
};

type HashRecord = {
  fingerprint: string;
  status: "checking" | "verified" | "unavailable";
  retryAt?: number;
  sha256?: string;
};

export const dedicatedModelLibrary = () => Boolean(process.env.STUDIO_MODEL_LIBRARY_URL);
export function modelLibraryUrl() {
  if (!dedicatedModelLibrary()) return modelLibraryWorker()?.url || "";
  const url = normalizeWorkerUrl(process.env.STUDIO_MODEL_LIBRARY_URL);
  if (!url) throw new Error("STUDIO_MODEL_LIBRARY_URL needs a plain HTTP(S) address.");
  return url;
}

let cached: Inventory = { files: [], paused: [], space: {}, writable: false };
let cacheUrl = "";
let refreshedAt = 0;

export function workerInventory() {
  return cacheUrl && cacheUrl === modelLibraryUrl()
    ? cached
    : { files: [], paused: [], space: {}, writable: false };
}
export function installedWorkerFiles({ files }: Pick<Inventory, "files">) {
  const result: Record<string, Set<string>> = {};
  for (const { path, size } of files) {
    const slash = path.indexOf("/");
    if (slash < 1 || size <= 0) continue;
    const folder = path.slice(0, slash);
    (result[folder] ||= new Set()).add(path.slice(slash + 1));
  }
  return Object.fromEntries(Object.entries(result).map(([folder, names]) => [folder, [...names]]));
}
export function workerCopy(spec: ModelFile) {
  return (cacheUrl === (spec.workerUrl || modelLibraryUrl()) ? cached.files : []).find(
    (item) => item.path === `${spec.folder}/${spec.file}`,
  );
}

async function request<Result>(
  endpoint: string,
  init: RequestInit & { duplex?: "half" } = {},
  workerUrl = modelLibraryUrl(),
): Promise<Result> {
  if (!process.env.STUDIO_WORKER_TOKEN)
    throw new Error("STUDIO_WORKER_TOKEN is required for the worker model library.");
  if (!workerUrl) throw new Error(noWorkerMessage("models"));
  const headers = new Headers(init.headers);
  for (const [name, value] of Object.entries(workerTokenHeader())) headers.set(name, value);
  const response = await fetch(`${workerUrl}/studio/worker/models${endpoint}`, {
    ...init,
    headers,
    redirect: "error",
    signal: init.signal || AbortSignal.timeout(endpoint === "/file" ? 2 * 60 * 60 * 1000 : 30000),
  });
  let result: Result & { ok: boolean; error?: string };
  try {
    result = await response.json();
  } catch {
    throw new Error(
      "The worker did not return a model-management response. Update its Studio node.",
    );
  }
  if (!response.ok || !result.ok)
    throw new Error(result.error || "The worker model library is unavailable.");
  return result;
}

type RefreshOptions = { force?: boolean; workerUrl?: string; signal?: AbortSignal };

export async function refreshWorkerModels({
  force = false,
  workerUrl = modelLibraryUrl(),
  signal,
}: RefreshOptions = {}) {
  // Without a worker that takes models nothing is installed yet, and there is nothing to ask.
  if (!workerUrl) return workerInventory();
  if (!force && cacheUrl === workerUrl && Date.now() - refreshedAt < 5000) return cached;
  const result = await request<Inventory>("", { signal }, workerUrl);
  cached = result;
  cacheUrl = workerUrl;
  refreshedAt = Date.now();
  return cached;
}

export async function workerModelFile<Action extends keyof FileOperations = "stat">(
  spec: ModelFile,
  action: Action | "stat" = "stat",
  extra: {
    repo?: string;
    revision?: string;
    path?: string;
    size?: number;
    note?: TransferNote;
    token?: string;
  } = {},
) {
  return request<FileOperations[Action]>(
    "/file",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        folder: spec.folder,
        file: spec.file,
        sha256: spec.sha256 || "",
        ...extra,
        action,
      }),
    },
    spec.workerUrl || modelLibraryUrl(),
  );
}

const fileHashes = new Map<string, HashRecord>();
let hashWorkerUrl = "";
let hashQueue = Promise.resolve();
let hashInventory: { workerUrl: string; pending: Promise<Inventory> } | undefined;

/** Cached physical hashes of installed copies; unverified files are hashed one at a time. */
export async function verifyWorkerFiles(keys: Iterable<string>): Promise<Map<string, HashRecord>> {
  const workerUrl = modelLibraryUrl();
  if (!workerUrl) return new Map();
  if (hashWorkerUrl !== workerUrl) {
    hashWorkerUrl = workerUrl;
    fileHashes.clear();
    hashQueue = Promise.resolve();
  }
  if (!hashInventory || hashInventory.workerUrl !== workerUrl) {
    const pending = refreshWorkerModels({ workerUrl, signal: AbortSignal.timeout(2000) }).finally(
      () => {
        if (hashInventory?.pending === pending) hashInventory = undefined;
      },
    );
    hashInventory = { workerUrl, pending };
  }
  const { files } = await hashInventory.pending;
  if (hashWorkerUrl !== workerUrl) return new Map();
  const installed = new Map<string, InventoryFile>();
  for (const file of files) if (!installed.has(file.path)) installed.set(file.path, file);
  for (const [key, record] of fileHashes)
    if (installed.get(key)?.fingerprint !== record.fingerprint) fileHashes.delete(key);

  const result = new Map<string, HashRecord>();
  for (const key of keys) {
    const fingerprint = installed.get(key)?.fingerprint;
    if (!fingerprint) continue;
    let record = fileHashes.get(key);
    if (
      !record ||
      (record.status === "unavailable" && (record.retryAt ?? Infinity) <= Date.now())
    ) {
      record = { fingerprint, status: "checking" };
      fileHashes.set(key, record);
      const hash = record;
      hashQueue = hashQueue.then(async () => {
        if (fileHashes.get(key) !== hash) return;
        const slash = key.indexOf("/");
        const spec = { workerUrl, folder: key.slice(0, slash), file: key.slice(slash + 1) };
        try {
          const verified = await workerModelFile(spec, "hash");
          if (
            verified.fingerprint === fingerprint &&
            /^[a-f0-9]{64}$/.test(verified.sha256 ?? "")
          ) {
            Object.assign(hash, { status: "verified", sha256: verified.sha256 });
            return;
          }
        } catch {
          // A failed check keeps the offer visible and can be retried later.
        }
        Object.assign(hash, { status: "unavailable", retryAt: Date.now() + 60_000 });
      });
    }
    result.set(key, record);
  }
  return result;
}

/** The model library worker's Radiance conversion (studio_worker/convert.py): start, status, cancel or clear. */
export async function workerRadiance(body: ConversionRequest) {
  return request<{ conversion: Conversion | null }>(
    "/radiance",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    modelLibraryUrl(),
  );
}

type UploadOptions = {
  offset: number;
  total: number;
  note: TransferNote;
  signal: AbortSignal;
  progress: (size: number) => void;
};

export async function uploadWorkerModel(
  spec: ModelFile,
  response: { body: ReadableStream<Uint8Array> },
  { offset, total, note, signal, progress }: UploadOptions,
) {
  const query = new URLSearchParams({
    folder: spec.folder,
    file: spec.file,
    offset: String(offset),
    size: String(total),
    sha256: spec.sha256 || "",
  });
  const reader = response.body.getReader();
  const body = new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else {
          progress(value.byteLength);
          controller.enqueue(value);
        }
      } catch (error) {
        controller.error(error);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  try {
    const metadata = JSON.stringify(note).replace(
      /[\u007f-\uffff]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
    const result = await request<{ size: number; already?: true }>(
      `/upload?${query}`,
      {
        method: "PUT",
        headers: { "X-Studio-Model-Metadata": metadata },
        body,
        duplex: "half",
        signal,
      },
      spec.workerUrl || modelLibraryUrl(),
    );
    await refreshWorkerModels({ force: true, workerUrl: spec.workerUrl || modelLibraryUrl() });
    return result;
  } finally {
    await reader.cancel().catch(() => {});
  }
}
