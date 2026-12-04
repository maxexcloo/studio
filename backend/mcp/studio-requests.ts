import querystring from "node:querystring";

import type { GenerationInput } from "../../shared/queue.ts";
import { outputFilenameBelongsToRequest } from "../account/account-ownership.ts";
import { accountAccessForId } from "../account/account-store.ts";
import { mcpAccount, multiUserEnabled } from "../account/multi-user-auth.ts";
import { multiUserRefusal, publicAccountPaths } from "../account/multi-user-gate.ts";
import { comfyFile, inDotFolder, localOutputFile } from "../comfy/comfy.ts";
import { comfyView, outputMime, ownerMediaTypes } from "../comfy/media-routes.ts";
import type { createGenerationAdmission } from "../domain/admission.ts";
import { type RouteAccount, findDirectRoute } from "../domain/direct-route.ts";
import { type QueueOrigin, queuePriority } from "../domain/store.ts";
import { filterVisibleGallery, galleryJobItems } from "../gallery/store.ts";
import { mediaType, outputMediaPattern } from "../persistence/media-paths.ts";
import { logger } from "../runtime/crash-log.ts";
import { routeLabel, step } from "../runtime/event-loop.ts";
import { outputIndex } from "./job-tracking.ts";
import { mcpOutputPath } from "./media-output.ts";

export type McpCredential = { token?: string; internal?: boolean };
type McpRequests = {
  app: object;
  admit: ReturnType<typeof createGenerationAdmission>;
  ownsItem: (owner: string, id: string) => boolean;
};
type GenerateInput = GenerationInput &
  Pick<QueueOrigin, "queueSet" | "queueBatch" | "parentItemId">;

type McpAnswer = Awaited<ReturnType<typeof comfyView>>;
type McpRequest = (
  method: string,
  route: string,
  input?: unknown,
  owner?: string,
  credential?: McpCredential,
  signal?: AbortSignal,
) => Promise<McpAnswer>;

/** A signed MCP result link's file for its owner, as `{ content, mime }`, or null. */
export async function resolveSignedMcpResult(owner: string, jobId: string, index: number) {
  if (!accountAccessForId(owner)?.authenticated) return null;
  const entries = galleryJobItems(jobId, owner);
  const visible = filterVisibleGallery(
    entries.filter(
      (entry) =>
        entry.ownerId === owner &&
        outputIndex(entry) === index &&
        entry.status === "done" &&
        (!entry.dream || entry.dream.state === "kept"),
    ),
    { disliked: true },
  );
  // Keep the target of already-working signed links when a legacy row shares their slot.
  const item = visible.find((entry) => entry.index === index) ?? visible.at(-1);
  if (!item || !mcpOutputPath(item.url)) return null;
  const source = new URL(item.url, "http://localhost");
  const filename = source.searchParams.get("filename") || "";
  const subfolder = source.searchParams.get("subfolder") || "";
  const type = source.searchParams.get("type") || "output";
  const request = { studioAccount: { userId: owner } };
  if (
    !ownerMediaTypes.has(type) ||
    !outputMediaPattern.test(filename) ||
    inDotFolder(subfolder) ||
    !outputFilenameBelongsToRequest(filename, subfolder, request)
  )
    return null;
  const mime = outputMime(filename);
  if (mime === "application/octet-stream") return null;
  // Studio media is served from its folder only, whichever worker made it, as a file to stream.
  const file = localOutputFile(filename, subfolder, type);
  if (file) return { file, mime };
  if (type === mediaType) return null;
  try {
    return { content: Buffer.from(await comfyFile(item.url, { timeout: 120000 })), mime };
  } catch {
    return null;
  }
}

/**
 * MCP's calls into Studio, in process: `(method, route, body, owner, credential, signal)` answers as the
 * route `app` registered with directRoute (domain/direct-route.ts) does, as `{ status, payload }` or
 * a file's `{ status, content, mime }`, after the gate a request with that credential meets
 * (multi-user-auth.ts mcpAccount). Generation is admitted with MCP's own queue priority; `admit` is
 * domain/admission.ts's.
 */
export function createMcpDomainRequest({ app, admit, ownsItem }: McpRequests): McpRequest {
  const request: McpRequest = async (method, route, input, owner, credential, signal) => {
    const url = new URL(route, "http://localhost");
    const routePath = url.pathname;
    let account: RouteAccount;
    if (multiUserEnabled) {
      account = mcpAccount(owner, credential, method, routePath);
      const refusal =
        !publicAccountPaths.has(routePath) && multiUserRefusal(account, method, routePath);
      if (refusal) return refusal;
    }
    const query = querystring.parse(url.search.slice(1));
    // A route reads its body as JSON, as it arrived over HTTP; an upload carries its file's bytes.
    const body: unknown =
      input === undefined || routePath === "/api/reference-assets/upload"
        ? input
        : JSON.parse(JSON.stringify(input));
    try {
      if (method === "GET" && routePath === "/comfy/view") return await comfyView(account, query);
      if (method === "POST" && routePath === "/api/generate")
        return await generate(body as GenerateInput, account);
      const found = findDirectRoute(app, method, routePath);
      if (!found) throw new Error(`Studio has no route ${method} ${routePath}.`);
      return await found.run(account, {
        params: found.params,
        query,
        body,
        stop: signal,
        fromMcp: true,
      });
    } catch (error) {
      // As Express answers a route that throws.
      logger.error(`MCP request ${method} ${routePath} failed`, error);
      return { status: 500, payload: {} };
    }
  };

  return (method, route, input, owner, credential, signal) =>
    step(routeLabel(method, route), () => request(method, route, input, owner, credential, signal));

  function generate(
    { queueSet, queueBatch, parentItemId, ...body }: GenerateInput,
    account: RouteAccount,
  ) {
    if (parentItemId && !ownsItem(account?.userId || "", parentItemId))
      return { status: 404, payload: { error: "Source result not found." } };
    // External chat work queues after manual Studio requests; its set keeps it together once started.
    return admit(body, account ?? undefined, undefined, {
      priority: queuePriority.mcp,
      queueSet,
      ...(queueBatch ? { queueBatch } : {}),
      ...(parentItemId ? { parentItemId } : {}),
    });
  }
}
