import { setTimeout as delay } from "node:timers/promises";

import { listensBeyondThisComputer } from "../http/client-trust.ts";
import { mediaFile, mediaType } from "../persistence/media-paths.ts";
import { noteWorkerReachable, workerReachable, workerUrl } from "./backends.ts";

type ComfyRequest = RequestInit & { timeout?: number; answerWithin?: number };
type FetchFailure = { name?: string; noWorker?: boolean };
type NodeInfo = Record<string, unknown>;
type NumericRange = {
  default?: number;
  min?: number;
  max?: number;
  step?: number;
  offset?: number;
};
type InputMeta = NumericRange & {
  options?: unknown[];
  tooltip?: string;
  maxLength?: number;
  max_length?: number;
};
type NodeInput = Record<string, [unknown, InputMeta?]>;
type Node = { input?: { required?: NodeInput; optional?: NodeInput } };
type NodeFailure = {
  class_type?: string;
  errors?: {
    name?: string;
    extra_info?: { input_name?: string };
    message?: string;
    type?: string;
    details?: unknown;
  }[];
};

export const host = process.env.HOST || "127.0.0.1";
export const networkListening = listensBeyondThisComputer(host);

/** The port asked for (PORT, else 8787). */
const requestedPort = Number(process.env.PORT || 8787);
// A live binding: PORT=0 (tests) listens on whichever port the system gives.
export let port = requestedPort;
export function setListeningPort(value: number) {
  port = Number(value) || requestedPort;
  return port;
}
/**
 * A subfolder with a dot folder anywhere in it, kept out of sight. Never
 * served, whether from Studio media or through ComfyUI.
 */
export function inDotFolder(subfolder: unknown = "") {
  // A query string can name it twice; every value counts.
  return ([] as unknown[]).concat(subfolder ?? "").some((value) =>
    String(value || "")
      .split(/[\\/]/)
      .some((part) => part.startsWith(".")),
  );
}
/**
 * Where a ComfyUI file's address (`query`, naming its `worker`; gallery/records.ts) is read from
 * that worker's /`route`. Throws for a worker that isn't configured.
 */
export function comfyFileUrl(query: Record<string, unknown>, route = "view") {
  const { worker, ...rest } = query;
  const params = new URLSearchParams(
    Object.entries(rest).flatMap(([key, value]) =>
      ([] as unknown[]).concat(value).map((item) => [key, String(item)]),
    ),
  );
  return `${workerUrl(String(worker || ""))}/${route}?${params}`;
}

/** The file behind an output URL's parts when it is Studio media; null otherwise. */
export function localOutputFile(
  filename: unknown,
  subfolder: unknown = "",
  type: unknown = "output",
) {
  return type === mediaType ? mediaFile(String(filename || ""), String(subfolder || "")) : null;
}

export function noteComfyReachable(worker: string | undefined) {
  noteWorkerReachable(worker, true);
}

/** Whether an error is a check of ours running out of time, not ComfyUI refusing or dropping it. */
export function isComfyTimeout(error: unknown) {
  const name = (error as FetchFailure | null)?.name;
  return name === "AbortError" || name === "TimeoutError";
}
/**
 * Call with what a fetch to ComfyUI threw. A cancelled request says nothing about ComfyUI, and a timed-out
 * one reads as busy: a busy ComfyUI takes the connection and answers late while its runs carry on.
 */
export function noteComfyFetchError(worker: string | undefined, error: unknown) {
  if (!isComfyTimeout(error) && !(error as FetchFailure | null)?.noWorker)
    noteWorkerReachable(worker, false, error);
}

/**
 * How long one request to ComfyUI may take before it counts as unanswered.
 * Uploads and file reads move whole images or videos; everything else is a
 * small JSON answer, and a ComfyUI that takes a minute for one is hung.
 */
function comfyTimeoutFor(pathname = "") {
  if (/^\/(upload\/|view\b)/.test(pathname)) return 5 * 60_000;
  if (/^\/object_info\b/.test(pathname)) return 2 * 60_000;
  return 60_000;
}

/**
 * One request to worker `worker`'s ComfyUI. `timeout` (ms) overrides the default for the path;
 * `answerWithin` (ms) gives up sooner when ComfyUI hasn't started answering, so a hung worker
 * fails fast while a large answer over a slow link still arrives. A caller's own `signal` still
 * cancels it early. A failed answer throws with `status` and the untouched `raw` text next to the
 * friendly message.
 */
export async function comfy<ResponseData = unknown>(
  worker: string | undefined,
  pathname: string,
  options: ComfyRequest = {},
): Promise<ResponseData> {
  const { answerWithin, timeout, ...init } = options;
  const limit = AbortSignal.timeout(
    Number(timeout) > 0 ? Number(timeout) : comfyTimeoutFor(pathname),
  );
  const answer = new AbortController();
  const unanswered = answerWithin
    ? setTimeout(
        () => answer.abort(new DOMException("No answer in time", "TimeoutError")),
        answerWithin,
      )
    : null;
  init.signal = AbortSignal.any(
    [init.signal, limit, answer.signal].filter((signal) => signal != null),
  );
  let response;
  try {
    try {
      response = await fetch(`${workerUrl(worker)}${pathname}`, init);
    } catch (error) {
      const failure = error as FetchFailure | null;
      // A dropped connection ("fetch failed") on a read is tried once more before ComfyUI counts as gone:
      // the link to a remote worker blips, and one lost GET shouldn't fail a run or a chat's request.
      // Only while this worker was answering: one already down fails at once.
      const method = String(init.method || "GET").toUpperCase();
      if (
        workerReachable(worker) !== true ||
        method !== "GET" ||
        init.signal?.aborted ||
        isComfyTimeout(error) ||
        failure?.noWorker ||
        failure?.name !== "TypeError"
      )
        throw error;
      await delay(250);
      response = await fetch(`${workerUrl(worker)}${pathname}`, init);
    }
  } catch (error) {
    noteComfyFetchError(worker, error);
    throw error;
  } finally {
    if (unanswered) clearTimeout(unanswered);
  }
  // A proxy in front of a stopped worker answers for it: for routing, that worker is offline.
  if ([502, 503, 504].includes(response.status))
    noteWorkerReachable(worker, false, new Error(`HTTP ${response.status}`));
  else noteComfyReachable(worker);
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    const raw = `Comfy ${response.status}: ${text || response.statusText}`;
    throw Object.assign(new Error(normalizeComfyError(raw)), { status: response.status, raw });
  }
  const type = response.headers.get("content-type") || "";
  return (
    type.includes("application/json") ? await response.json() : await response.arrayBuffer()
  ) as ResponseData;
}

/** A ComfyUI file by its /comfy/view address, read from the worker it names. */
export function comfyFile(url: string | undefined, options?: ComfyRequest) {
  const { worker = "", ...query } = Object.fromEntries(
    new URLSearchParams(String(url).split("?")[1] || ""),
  );
  return comfy<ArrayBuffer>(worker, `/view?${new URLSearchParams(query)}`, options);
}

/** `comfy` bound to one worker, for helpers that make several requests. */
export const comfyOn =
  (worker: string | undefined) =>
  <ResponseData = unknown>(pathname: string, options?: ComfyRequest) =>
    comfy<ResponseData>(worker, pathname, options);

export function normalizeComfyError(message: unknown = "") {
  let text = String(message || "").trim();
  const jsonMatch = text.match(/\{[\s\S]*\}$/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as {
        error?: { message?: string };
        node_errors?: Record<string, NodeFailure>;
      };
      const nodeErrors = parsed?.node_errors || {};
      const details = Object.entries(nodeErrors).flatMap(([nodeId, node]) =>
        (node?.errors || []).map((error) => {
          const name = error?.name || node?.class_type || `node ${nodeId}`;
          const input = error?.extra_info?.input_name;
          const detail = error?.message || error?.type || "invalid value";
          const why = String(error?.details || "").slice(0, 160);
          return `${name}${input ? ` (${input})` : ""}: ${detail}${why ? `: ${why}` : ""}`;
        }),
      );
      text = details.length
        ? `${parsed?.error?.message || "Prompt validation failed"}: ${details.slice(0, 3).join("; ")}`
        : parsed?.error?.message || text;
    } catch {
      // Keep the original ComfyUI error text.
    }
  }
  if (/float4_e2m1fn_x2/i.test(text)) {
    return "This NVFP4 model needs a newer PyTorch build. Use a non-NVFP4 model or update ComfyUI's PyTorch.";
  }
  // Only ComfyUI's own out-of-memory wording: "illegal memory access" or an
  // "allocation" in some other message is a different failure.
  if (/out of memory|OutOfMemoryError|Allocation on device/i.test(text)) {
    return "ComfyUI ran out of GPU memory. Try a smaller size, fewer steps, or a lighter model.";
  }
  if (/cannot import|no module named|module .* has no attribute|attributeerror/i.test(text)) {
    return "ComfyUI hit a Python error. Check that the model, custom nodes and PyTorch version work together.";
  }
  return text || "ComfyUI request failed.";
}

export function optionsFor<Option = unknown>(
  info: NodeInfo | null | undefined,
  node: string | undefined,
  key: string | undefined,
): Option[] {
  if (!node || !key) return [];
  const inputs = (info?.[node] as Node | undefined)?.input;
  const input = inputs?.required?.[key] ?? inputs?.optional?.[key];
  if (!Array.isArray(input)) return [];
  if (Array.isArray(input[0])) return input[0] as Option[];
  if (Array.isArray(input[1]?.options)) return input[1].options as Option[];
  return [];
}

function hasNode(info: NodeInfo | null | undefined, node: string) {
  return Boolean(info?.[node]);
}

export function missingNodes(info: NodeInfo | null | undefined, nodes: string[] = []) {
  return nodes.filter((node) => !hasNode(info, node));
}
export function nodeRange(
  info: NodeInfo | null | undefined,
  node: string,
  key: string,
  fallback: NumericRange = {},
): NumericRange {
  const meta = (info?.[node] as Node | undefined)?.input?.required?.[key]?.[1];
  return typeof meta === "object" && !Array.isArray(meta) ? { ...fallback, ...meta } : fallback;
}

export function textRange(info: NodeInfo | null | undefined, node: string, key: string) {
  const meta = (info?.[node] as Node | undefined)?.input?.required?.[key]?.[1];
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return {};
  const tooltip = String(meta.tooltip || "");
  const match = tooltip.match(/maximum(?: length)? (?:is |of )?([0-9,]+)\s*(?:characters|chars)?/i);
  const parsedMax = match ? Number(match[1].replace(/,/g, "")) : undefined;
  return {
    ...meta,
    max: Number(meta.max || meta.maxLength || meta.max_length || parsedMax || 0) || undefined,
  };
}
