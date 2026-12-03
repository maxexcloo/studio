import path from "node:path";

import { isCivitaiHost } from "../../shared/civitai.ts";
import { civitaiFetch, civitaiTokenStatus } from "../civitai/access.ts";
import { digest } from "../domain/values.ts";
// Every catalogue request goes through Hugging Face access: token and mirror (hf-access.ts).
import { hfFetch as fetch, hfAccessNote, hfMirrored, hfTokenValue } from "../hf-access.ts";
import {
  modelLibraryUrl,
  refreshWorkerModels,
  uploadWorkerModel,
  workerCopy,
  workerInventory,
  workerModelFile,
} from "../worker-models.ts";

/**
 * Streams catalogue files and verified provider files into the worker's model
 * library (worker-models.ts). Callers resolve each file on the server and look
 * it up by ID, so a browser request can never point the server at an arbitrary
 * URL or path. One file downloads at a time; the rest wait in order. A stopped
 * download keeps its partial file on the worker, so it resumes where it left off.
 *
 * Resuming asks for the rest only if the file is still the one it started
 * (If-Range with the ETag or Last-Modified it saw), so a file changed on
 * Hugging Face in between starts over instead of being glued onto the old
 * half. The worker checks a finished file against its catalogue SHA-256.
 */

// The file types each folder accepts. Ultralytics detectors exist only as pickled `.pt`, so that
// type is allowed in their folder alone (the catalogue's face detector, checked against its hash).
const weights = /\.(safetensors|gguf)$/i;
const allowedFolders = new Map([
  ["checkpoints", weights],
  ["clip_vision", weights],
  ["diffusion_models", weights],
  ["loras", weights],
  ["SEEDVR2", weights],
  ["text_encoders", weights],
  ["ultralytics_bbox", /\.pt$/i],
  ["vae", weights],
]);
type ModelFile = Parameters<typeof workerCopy>[0];
type DownloadSpec = ModelFile & {
  id: string;
  url: string;
  label?: string;
  bytes?: number;
  alternatives?: DownloadSpec[];
};
type DownloadEntry = Omit<DownloadSpec, "label" | "alternatives"> & {
  label: string;
  status: "queued" | "downloading" | "done" | "failed" | "paused" | "cancelled";
  controller?: AbortController;
  receivedBytes: number;
  totalBytes: number;
  bytesPerSecond: number;
  queuedAt: number;
  startedAt?: number;
  finishedAt?: number;
  error: string;
  alternatives: DownloadSpec[];
  already?: boolean;
  unavailable?: boolean;
  retryable?: boolean;
  needsBrowser?: boolean;
  reconnecting?: number;
  fallbackFrom?: string;
  fellBackTo?: string;
};
type DownloadFailure = {
  code?: string;
  cause?: { code?: string };
  message?: string;
  status?: number;
  final?: boolean;
  browser?: boolean;
};
type ResumeNote = { etag?: string; lastModified?: string };
type DownloadTransport = (
  entry: DownloadEntry,
  signal: AbortSignal,
  helpers: { finalError: typeof finalError },
) => Promise<void>;

const allowedHost = (host: string) => isCivitaiHost(host) || host === "huggingface.co";

const queue: DownloadEntry[] = [];
let active: DownloadEntry | null = null;

// Native download tests inject their transport without fetching real model weights.
let transport: DownloadTransport | null = null;
export function setDownloadTransport(fn: DownloadTransport | null) {
  transport = fn;
}

function snapshot(entry: DownloadEntry | null) {
  if (!entry) return null;
  const { controller, alternatives, url, workerUrl, ...rest } = entry;
  return rest;
}

export function downloadState() {
  return {
    active: snapshot(active),
    queued: queue.map(snapshot),
    recent: recent.map(snapshot),
    paused: pausedDownloads(),
    space: workerInventory().space,
  };
}

/** Half-finished files on the worker that nothing is fetching right now. */
function pausedDownloads() {
  const busy = new Set(
    [active, ...queue]
      .filter((entry) => entry !== null)
      .map((entry) => `${entry.folder}/${entry.file}`),
  );
  return workerInventory().paused.filter((entry) => !busy.has(`${entry.folder}/${entry.file}`));
}

const recent: DownloadEntry[] = [];
function remember(entry: DownloadEntry) {
  recent.unshift(entry);
  recent.splice(8);
}

/** Refuses anything but a model file from Civitai or Hugging Face for a model folder. */
function checkSpec(spec: DownloadSpec) {
  const extension = allowedFolders.get(spec.folder);
  if (!extension) throw new Error("That file doesn't belong in a ComfyUI model folder.");
  const name = path.basename(String(spec.file || ""));
  if (!name || name !== spec.file || !extension.test(name))
    throw new Error("That isn't a downloadable model file.");
  const url = new URL(spec.url);
  if (
    url.protocol !== "https:" ||
    !allowedHost(url.hostname) ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443")
  )
    throw new Error("Only Civitai and Hugging Face downloads are supported.");
}

/** The worker's copy of the file, as its last inventory listed it. */
export function existingCopy(spec: ModelFile) {
  return (workerCopy(spec)?.size ?? 0) > 0 ? `worker:${spec.folder}/${spec.file}` : "";
}

/**
 * An error that trying again will not fix (full disk, gated file). `browser`:
 * the file needs a Hugging Face login, so the way on is its page, not a retry.
 */
function finalError(message: string, { browser = false } = {}) {
  return Object.assign(new Error(message), { final: true, browser });
}

/** A dropped or refused connection, as undici reports it, rather than an answer from the server. */
export function isNetworkError(value: unknown) {
  const error = value as DownloadFailure | undefined;
  const code = error?.code || error?.cause?.code || "";
  return (
    value instanceof TypeError ||
    /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|UND_ERR_\w+)$/.test(code) ||
    /terminated|fetch failed|socket|other side closed/i.test(error?.message || "")
  );
}

// A connection that drops mid-file is tried again by itself, waiting a little longer each time.
const retryDelaysMs = [2000, 5000, 12000];

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

/** The catalogue's published SHA-256 for a file, lower case, or "" when it has none. */
function catalogueSha256(spec: DownloadSpec) {
  return /^[0-9a-f]{64}$/i.test(String(spec?.sha256 || ""))
    ? String(spec.sha256).toLowerCase()
    : "";
}

/** Queue one catalogue file. Returns the queued entry, or the running one if it is already going. */
export function startDownload(spec: DownloadSpec) {
  checkSpec(spec);
  const same = (entry: DownloadEntry | null) =>
    entry && entry.folder === spec.folder && entry.file === spec.file;
  if (same(active)) return snapshot(active);
  const waiting = queue.find(same);
  if (waiting) return snapshot(waiting);
  const entry: DownloadEntry = {
    workerUrl: modelLibraryUrl(),
    id: spec.id,
    file: spec.file,
    folder: spec.folder,
    label: spec.label || spec.file,
    url: spec.url,
    sha256: catalogueSha256(spec),
    status: "queued",
    receivedBytes: 0,
    totalBytes: Number(spec.bytes || 0),
    bytesPerSecond: 0,
    queuedAt: Date.now(),
    error: "",
    // Other builds of the same part, tried in order if this one is gone or gated.
    alternatives: Array.isArray(spec.alternatives) ? spec.alternatives : [],
  };
  queue.push(entry);
  pump();
  return snapshot(entry);
}

export function cancelDownload(id: string) {
  if (active && active.id === id) {
    active.controller?.abort();
    return snapshot(active);
  }
  const index = queue.findIndex((entry) => entry.id === id);
  if (index < 0) return null;
  const [entry] = queue.splice(index, 1);
  entry.status = entry.receivedBytes ? "paused" : "cancelled";
  remember(entry);
  return snapshot(entry);
}

async function pump() {
  if (active) return;
  const entry = queue.shift();
  if (!entry) return;
  active = entry;
  entry.controller = new AbortController();
  entry.status = "downloading";
  entry.startedAt = Date.now();
  const signal = entry.controller.signal;
  const attempt = () =>
    transport ? transport(entry, signal, { finalError }) : fetchIntoWorker(entry, signal);
  try {
    for (let retry = 0; ; retry += 1) {
      try {
        await attempt();
        break;
      } catch (error) {
        if (signal.aborted || !isNetworkError(error) || retry >= retryDelaysMs.length) throw error;
        entry.bytesPerSecond = 0;
        entry.reconnecting = retry + 1;
        await wait(retryDelaysMs[retry], signal);
      }
    }
    entry.status = "done";
  } catch (error) {
    const failure = error as DownloadFailure;
    const cancelled = signal.aborted;
    entry.status = cancelled ? "paused" : "failed";
    const percent = entry.totalBytes
      ? Math.floor((entry.receivedBytes / entry.totalBytes) * 100)
      : 0;
    entry.error = cancelled
      ? ""
      : failure?.code === "ENOSPC"
        ? "The disk is full. Free some space and try again. The download resumes where it stopped."
        : isNetworkError(error)
          ? `The connection to Hugging Face kept dropping${percent ? ` at ${percent}%` : ""}. Check the internet connection and try again. The download resumes where it stopped.`
          : failure?.message || "Download failed.";
    // Retrying only helps when the network was the problem.
    entry.retryable = cancelled || !failure?.final;
    entry.needsBrowser = Boolean(failure?.browser);
    entry.unavailable = !cancelled && unavailable(failure);
  }
  delete entry.reconnecting;
  entry.finishedAt = Date.now();
  const finished = entry;
  active = null;
  delete finished.controller;
  finished.bytesPerSecond = 0;
  const next = fallbackFor(finished);
  if (next) {
    finished.fellBackTo = next.file;
    queue.unshift(next);
  }
  remember(finished);
  pump();
}

/** Gone from its address (404, 410) or gated (401, 403): another build of the part may still be there. */
function unavailable(error: DownloadFailure) {
  const status =
    Number(error?.status) ||
    Number(/\b(?:HTTP|answered) (\d{3})\b/.exec(error?.message || "")?.[1] || 0);
  return (
    Boolean(error?.browser) || status === 404 || status === 410 || status === 401 || status === 403
  );
}

/**
 * The next catalogue build of a part whose download is gone or gated, queued in
 * its place so "Get" still ends with a working file. Builds already on disk
 * count as done; nothing is tried twice.
 */
function fallbackFor(failed: DownloadEntry): DownloadEntry | null {
  if (failed.status !== "failed" || !failed.unavailable) return null;
  const rest = [...(failed.alternatives || [])];
  while (rest.length) {
    const spec = rest.shift();
    if (!spec) break;
    const same = (entry: DownloadEntry) => entry.folder === spec.folder && entry.file === spec.file;
    if (queue.some(same)) return null;
    try {
      checkSpec(spec);
    } catch {
      continue;
    }
    if (existingCopy(spec)) return null;
    return {
      workerUrl: failed.workerUrl,
      // Checked against its own published checksum, like the build it stands in for.
      id: spec.id,
      file: spec.file,
      folder: spec.folder,
      label: spec.label || spec.file,
      url: spec.url,
      sha256: catalogueSha256(spec),
      status: "queued",
      receivedBytes: 0,
      totalBytes: Number(spec.bytes || 0),
      bytesPerSecond: 0,
      queuedAt: Date.now(),
      error: "",
      alternatives: rest,
      fallbackFrom: failed.file,
    };
  }
  return null;
}

/** What If-Range needs: a strong ETag, else the Last-Modified date. Nothing for notes from before. */
export function resumeValidator(saved: ResumeNote = {}) {
  const etag = String(saved.etag || "");
  if (etag && !etag.startsWith("W/")) return etag;
  return String(saved.lastModified || "");
}

/** Whether a response is for the same file the saved part came from, as far as the server says. */
function sameFile(saved: ResumeNote, response: Response) {
  const etag = response.headers.get("etag");
  if (saved.etag && etag) return saved.etag === etag;
  const lastModified = response.headers.get("last-modified");
  if (saved.lastModified && lastModified) return saved.lastModified === lastModified;
  return true;
}

/** Throws away a stopped download's partial file. */
export function discardDownload(spec: DownloadSpec) {
  const workerUrl =
    [active, ...queue].find((entry) => entry?.id === spec.id)?.workerUrl || modelLibraryUrl();
  cancelDownload(spec.id);
  return workerModelFile({ ...spec, workerUrl }, "discard").then(() => {
    for (const entry of recent) {
      if (entry.folder !== spec.folder || entry.file !== spec.file) continue;
      if (entry.status === "paused") entry.status = "cancelled";
      if (["cancelled", "failed"].includes(entry.status)) entry.receivedBytes = 0;
    }
    return refreshWorkerModels({ force: true, workerUrl });
  });
}

/** Studio keeps provider credentials; only streamed weights and resume metadata reach the worker. */
async function fetchIntoWorker(entry: DownloadEntry, signal: AbortSignal) {
  await refreshWorkerModels({ force: true, workerUrl: entry.workerUrl });
  const sha256 = entry.sha256?.toLowerCase();
  if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256))
    throw finalError("The worker requires a published SHA-256 checksum.");
  const source = digest(entry.url);
  const saved = await workerModelFile(entry);
  if (saved.size > 0) {
    const existing = await workerModelFile(entry, "hash");
    if (existing.sha256 !== sha256)
      throw finalError(
        "A different model already uses this filename. Keep it or replace it explicitly.",
      );
    entry.receivedBytes = existing.size;
    entry.totalBytes = existing.size;
    entry.already = true;
    return;
  }
  const hub = hubFile(entry.url);
  if (hub && !hfMirrored()) return fetchOnWorker(entry, hub, source, signal);
  const bound = saved.note?.source === source && saved.note?.sha256 === sha256;
  let offset = bound ? saved.partialBytes || 0 : 0;
  const note = saved.note || {};
  const request = isCivitaiHost(new URL(entry.url).hostname) ? civitaiFetch : fetch;
  const validator = resumeValidator(note);
  const headers = offset
    ? { range: `bytes=${offset}-`, ...(validator ? { "if-range": validator } : {}) }
    : {};
  let response = await request(entry.url, { redirect: "follow", signal, headers });
  if (
    offset &&
    (response.status === 416 || (response.status === 206 && !sameFile(note, response)))
  ) {
    await response.body?.cancel().catch(() => {});
    offset = 0;
    response = await request(entry.url, { redirect: "follow", signal });
  }
  if (response.status === 200) offset = 0;
  if (!response.ok || !response.body || (offset && response.status !== 206)) {
    await response.body?.cancel().catch(() => {});
    throw Object.assign(new Error(refusal(entry.url, response.status)), {
      status: response.status,
      final: [401, 403, 404, 410].includes(response.status),
    });
  }
  const length = Number(response.headers.get("content-length") || 0);
  const total = length ? offset + length : Number(entry.totalBytes || 0);
  if (!Number.isSafeInteger(total) || total <= 0 || total > 256 * 1024 ** 3) {
    await response.body.cancel();
    throw finalError("The provider did not supply a model size for the worker transfer.");
  }
  if (offset) {
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") || "");
    if (!range || Number(range[1]) !== offset || Number(range[3]) !== total) {
      await response.body.cancel();
      throw finalError("The provider returned an inconsistent resume range.");
    }
  }
  entry.totalBytes = total;
  entry.receivedBytes = offset;
  let started = Date.now();
  let bytes = 0;
  const result = await uploadWorkerModel(
    entry,
    { body: response.body },
    {
      offset,
      total,
      signal,
      note: {
        source,
        id: entry.id,
        label: entry.label,
        etag: response.headers.get("etag") || note.etag || "",
        lastModified: response.headers.get("last-modified") || note.lastModified || "",
      },
      progress(size) {
        entry.receivedBytes += size;
        bytes += size;
        const elapsed = Date.now() - started;
        if (elapsed >= 1000) {
          entry.bytesPerSecond = (bytes * 1000) / elapsed;
          started = Date.now();
          bytes = 0;
        }
      },
    },
  );
  entry.receivedBytes = result.size;
  entry.totalBytes = result.size;
}

/** What a provider's refusal asks of the administrator, rather than a bare status. */
function refusal(url: string, status: number) {
  const hub = hubFile(url);
  if (hub && [401, 403].includes(status)) return hfAccessNote(hub.repo);
  if (isCivitaiHost(new URL(url).hostname) && [401, 403].includes(status))
    return !civitaiTokenStatus().set
      ? "Civitai needs a token for this download: add CIVITAI_API_TOKEN to the deployment."
      : status === 401
        ? "Civitai rejected the deployment's token: replace CIVITAI_API_TOKEN."
        : "Civitai refused this download: the version may be in early access or paid. Check it on Civitai.";
  return `The model provider answered HTTP ${status}.`;
}

/** The repo, revision and path of a pinned huggingface.co/<owner>/<repo>/resolve/<revision>/<path> address. */
function hubFile(value: string) {
  const url = new URL(value);
  if (url.hostname !== "huggingface.co") return null;
  const [owner, repo, operation, revision, ...path] = url.pathname
    .split("/")
    .filter(Boolean)
    .map(decodeURIComponent);
  if (operation !== "resolve" || !revision || !path.length) return null;
  return { repo: `${owner}/${repo}`, revision, path: path.join("/") };
}

/**
 * Hugging Face files download on the worker itself (huggingface_hub with hf_xet), far faster than
 * streaming them through Studio. Studio starts it, then follows the worker's progress; asking again
 * for a transfer the worker is already running just rejoins it, as after a Studio restart.
 */
async function fetchOnWorker(
  entry: DownloadEntry,
  hub: NonNullable<ReturnType<typeof hubFile>>,
  source: string,
  signal: AbortSignal,
) {
  await workerModelFile(entry, "fetch", {
    ...hub,
    size: Number(entry.totalBytes || 0),
    token: hfTokenValue(),
    note: { source, id: entry.id, label: entry.label },
  });
  const stop = () => workerModelFile(entry, "cancel").catch(() => {});
  signal.addEventListener("abort", stop, { once: true });
  let last = { at: Date.now(), bytes: entry.receivedBytes };
  try {
    for (;;) {
      await wait(1000, signal);
      const state = await workerModelFile(entry);
      entry.receivedBytes = Math.max(state.partialBytes || 0, state.size || 0);
      const now = Date.now();
      entry.bytesPerSecond = ((entry.receivedBytes - last.bytes) * 1000) / (now - last.at);
      last = { at: now, bytes: entry.receivedBytes };
      if (state.size > 0) break;
      if (state.error) throw finalError(state.error);
      if (!state.fetching) throw new Error("The worker stopped downloading. Try again to resume.");
    }
  } finally {
    signal.removeEventListener("abort", stop);
  }
  entry.totalBytes = entry.receivedBytes;
  await refreshWorkerModels({ force: true, workerUrl: entry.workerUrl });
}
