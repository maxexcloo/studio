import type { Application, Request } from "express";

import { type AccountIdentity, ownerIdForRequest } from "../account/account-ownership.ts";
import { directRoute } from "../domain/direct-route.ts";
import {
  clearPromptHistory,
  forgetPrompts,
  listPrompts,
  promptHistoryEnabled,
  setPromptHistoryEnabled,
  setPromptLiked,
} from "./prompt-history.ts";

type HistoryRequest = Request<
  Record<string, string>,
  unknown,
  { text?: unknown; liked?: unknown; kind?: unknown; keepLiked?: unknown }
> & { studioAccount?: AccountIdentity };

const promptKind = (kind: unknown) => (kind === "negative" ? "negative" : "positive");

/**
 * Each account's prompt history (prompt-history.ts): list, like, forget and clear. MCP's
 * preferences tool shares the listing and Keep Recent Prompts.
 */
export function registerPromptHistoryRoutes(app: Pick<Application, "post">) {
  directRoute(app, "GET", "/api/prompts", (account, { query }) => {
    const ownerId = account?.userId || "";
    const kind = promptKind(query.kind);
    return {
      status: 200,
      headers: { "Cache-Control": "private, no-store, max-age=0" },
      payload: {
        prompts: listPrompts(kind, ownerId),
        enabled: promptHistoryEnabled(kind, ownerId),
      },
    };
  });

  directRoute(app, "POST", "/api/prompts/enabled", (account, { body }) => {
    const ownerId = account?.userId || "";
    const prompts = setPromptHistoryEnabled(body?.enabled !== false, ownerId);
    return {
      status: 200,
      payload: { ok: true, prompts, enabled: promptHistoryEnabled("positive", ownerId) },
    };
  });

  app.post("/api/prompts/pin", (req: HistoryRequest, res) => {
    res.json({
      ok: true,
      prompts: setPromptLiked(
        String(req.body?.text || ""),
        Boolean(req.body?.liked),
        promptKind(req.body?.kind),
        ownerIdForRequest(req),
      ),
    });
  });

  app.post("/api/prompts/forget", (req: HistoryRequest, res) => {
    res.json({
      ok: true,
      prompts: forgetPrompts(
        [String(req.body?.text || "")],
        new Set(),
        promptKind(req.body?.kind),
        ownerIdForRequest(req),
      ),
    });
  });

  app.post("/api/prompts/clear", (req: HistoryRequest, res) => {
    res.json({
      ok: true,
      prompts: clearPromptHistory(
        { keepLiked: req.body?.keepLiked !== false },
        promptKind(req.body?.kind),
        ownerIdForRequest(req),
      ),
    });
  });
}
