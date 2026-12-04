import crypto from "node:crypto";
import path from "node:path";

import { comfy } from "../comfy/comfy.ts";
import { dataDir } from "../persistence/data-dir.ts";
import { writeBytesFileAsync } from "../persistence/json-store.ts";
import { mediaPath, mediaSubfolder, mediaUrls } from "../persistence/media-paths.ts";
import { runtimeDatabase } from "../persistence/runtime.ts";
import { logWarning } from "../runtime/crash-log.ts";
import { workerTokenHeader } from "../runtime/workers.ts";

/*
 * Runs already moved into Studio media, by job ID (studio_ingested_jobs, the newest 20,000).
 * Each stored copy gets a unique name, so a run left in ComfyUI's history (a failed cleanup) can
 * only be told apart from a new one by its job; recovery skips these instead of importing twice.
 */
const maxIngested = 20_000;
export function noteIngested(jobIds: Iterable<string | null | undefined>) {
  try {
    const db = runtimeDatabase(dataDir);
    const insert = db.prepare(
      "INSERT OR IGNORE INTO studio_ingested_jobs (job_id, at) VALUES (?, ?)",
    );
    let added = false;
    for (const id of jobIds) if (id && insert.run(String(id), Date.now()).changes) added = true;
    if (added)
      db.prepare(
        "DELETE FROM studio_ingested_jobs WHERE rowid <= (SELECT rowid FROM studio_ingested_jobs ORDER BY rowid DESC LIMIT 1 OFFSET ?)",
      ).run(maxIngested);
  } catch (error) {
    logWarning(`Could not record ingested runs: ${(error as Error).message}`);
  }
}
/**
 * ComfyUI as a worker (media-paths.ts): a finished output is copied over
 * ComfyUI's /view API into Studio media, and only once that copy is safely on
 * disk is ComfyUI asked to delete its own (comfyui/studio_worker). An output that
 * cannot be fetched keeps its ComfyUI address, so nothing is lost.
 */

const missingWorker = new Set<string | undefined>();
type Output = { url?: string | null; thumbnailUrl?: string; outputName?: string };
type ComfyFile = { filename: string; subfolder: string; type: "output" | "temp" | "input" };

function comfyRef(url?: string | null): ComfyFile | null {
  const value = String(url || "");
  if (!value.startsWith("/comfy/view?")) return null;
  const params = new URLSearchParams(value.slice(value.indexOf("?") + 1));
  const type = params.get("type") || "output";
  if (type !== "output" && type !== "temp") return null;
  const filename = params.get("filename") || "";
  return filename ? { filename, subfolder: params.get("subfolder") || "", type } : null;
}

/** ComfyUI reuses its numbering once its copies are deleted, so every stored name is made unique. */
function storedName(filename: string) {
  const stamp = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
  return `${stamp}-${path.basename(filename)}`;
}

/** One output into Studio media: the rewritten output, and the ComfyUI file to remove, or null when it stays put. */
async function ingestOutput<T extends Output | null | undefined>(
  worker: string | undefined,
  output: T,
  ownerId = "",
) {
  const ref = comfyRef(output?.url);
  if (!ref) return null;
  const bytes = Buffer.from(
    await comfy(worker, `/view?${new URLSearchParams(ref)}`, { timeout: 120_000 }),
  );
  const subfolder = mediaSubfolder(ownerId);
  const filename = storedName(ref.filename);
  const file = mediaPath(filename, subfolder);
  if (!file) throw new Error("This output's name cannot be stored.");
  await writeBytesFileAsync(file, bytes, { mode: 0o600 });
  return {
    output: { ...output, ...mediaUrls(filename, subfolder), filename, comfyFilename: ref.filename },
    comfyFile: ref,
  };
}

/**
 * A run's results (each picture with its optional upscale) on `worker` into Studio media.
 * The returned `comfyFiles` are removed from ComfyUI only after the gallery
 * has the new addresses (removeComfyFiles).
 */
export async function ingestRunResults<
  T extends { output?: Output | null; upscale?: Output | null },
>(worker: string | undefined, results: readonly T[], ownerId = "", { strict = false } = {}) {
  const move = async <U extends Output | null | undefined>(output: U) => {
    if (!output?.url) return { output, comfyFile: null };
    try {
      const moved = await ingestOutput(worker, output, ownerId);
      return moved || { output, comfyFile: null };
    } catch (error) {
      if (strict) throw error;
      logWarning(`Keeping an output in ComfyUI: ${(error as Error).message}`);
      return { output, comfyFile: null };
    }
  };
  // Every picture and upscale comes across at once; the order of what ComfyUI removes stays the run's order.
  const pairs = await Promise.all(
    results.map((result) =>
      Promise.all([
        move<T["output"]>(result.output),
        result.upscale ? move<T["upscale"]>(result.upscale) : null,
      ]),
    ),
  );
  const comfyFiles = pairs
    .flatMap(([output, upscale]) => [output.comfyFile, upscale?.comfyFile])
    .filter((file) => file != null);
  const moved = results.map((result, index) => {
    const [output, upscale] = pairs[index];
    return {
      ...result,
      output: output.output,
      ...(upscale ? { upscale: upscale.output } : {}),
    };
  });
  return { results: moved, comfyFiles };
}

/**
 * Gallery records recovered from ComfyUI's history (a restart between a run
 * finishing and its delivery) on `worker` into Studio media, keeping each record's title.
 */
type RecoveredRecord = Output & { ownerId?: string; upscale?: Output };

export async function ingestRecords<T extends RecoveredRecord>(
  worker: string,
  records: readonly T[],
) {
  const comfyFiles: ComfyFile[] = [];
  const move = async (output: Output, ownerId: string) => {
    try {
      const moved = await ingestOutput(worker, output, ownerId);
      if (!moved) return null;
      comfyFiles.push(moved.comfyFile);
      return moved.output;
    } catch (error) {
      logWarning(`Keeping a recovered output in ComfyUI: ${(error as Error).message}`);
      return null;
    }
  };
  const result = [];
  for (const record of records) {
    const moved = record?.url ? await move(record, record.ownerId || "") : null;
    const next = moved
      ? {
          ...record,
          url: moved.url,
          thumbnailUrl: moved.thumbnailUrl,
          id: moved.url,
          outputName: moved.filename,
        }
      : { ...record };
    if (record?.upscale?.url) {
      const upscale = await move(record.upscale, record.ownerId || "");
      if (upscale)
        next.upscale = {
          ...record.upscale,
          url: upscale.url,
          thumbnailUrl: upscale.thumbnailUrl,
          outputName: upscale.filename,
        };
    }
    result.push(next);
  }
  return { records: result, comfyFiles };
}

/** Asks `backend`'s Studio worker node to delete files its ComfyUI no longer needs. Never throws. */
export async function removeComfyFiles(
  backend: string | undefined,
  files?: readonly (ComfyFile | null | undefined)[] | null,
): Promise<{ deleted: number; skipped: number }> {
  const all = (files || []).filter((file) => file?.filename);
  // The worker takes at most 256 names a call.
  if (all.length > 256) {
    let deleted = 0;
    for (let start = 0; start < all.length; start += 256)
      deleted += (await removeComfyFiles(backend, all.slice(start, start + 256))).deleted;
    return { deleted, skipped: all.length - deleted };
  }
  const list = all;
  if (!list.length) return { deleted: 0, skipped: 0 };
  try {
    const result = await comfy<{ deleted?: number }>(backend, "/studio/worker/delete", {
      method: "POST",
      headers: { "content-type": "application/json", ...workerTokenHeader() },
      body: JSON.stringify({ files: list }),
      timeout: 15_000,
    });
    missingWorker.delete(backend);
    return {
      deleted: Number(result?.deleted || 0),
      skipped: list.length - Number(result?.deleted || 0),
    };
  } catch (error) {
    if (!missingWorker.has(backend)) {
      missingWorker.add(backend);
      const failure = error as Error & { status?: number };
      logWarning(
        `ComfyUI (${backend}) kept its copies: install the Studio worker node (comfyui/studio_worker) to remove them. ${failure.status === 404 ? "" : failure.message}`.trim(),
      );
    }
    return { deleted: 0, skipped: list.length };
  }
}

/** Staged inputs a run made just for itself; shared content-named inputs stay for other runs. */
export function temporaryInputFiles(
  body?: { referenceAssets?: (null | { temporary?: boolean; comfyName?: string })[] } | null,
): ComfyFile[] {
  return (body?.referenceAssets || []).flatMap((item) => {
    if (!item?.temporary || !item.comfyName) return [];
    const name = String(item.comfyName);
    const folder = path.dirname(name);
    return [
      { type: "input", filename: path.basename(name), subfolder: folder === "." ? "" : folder },
    ];
  });
}
