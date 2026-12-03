import { ownerIdForRequest } from "./account-ownership.ts";
import { directRoute } from "./domain/direct-route.ts";
import {
  clearPromptHistory,
  forgetPrompts,
  listPrompts,
  promptHistoryEnabled,
  setPromptHistoryEnabled,
  setPromptLiked,
} from "./prompt-history.js";

/**
 * Each account's prompt history (prompt-history.js): list, like, forget and clear. MCP's
 * preferences tool shares the listing and Keep Recent Prompts.
 */
export function registerPromptHistoryRoutes(app) {
  directRoute(app, "GET", "/api/prompts", (account, { query }) => {
    const ownerId = account?.userId || "";
    return {
      status: 200,
      headers: { "Cache-Control": "private, no-store, max-age=0" },
      payload: {
        prompts: listPrompts(query.kind, ownerId),
        enabled: promptHistoryEnabled(query.kind, ownerId),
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

  app.post("/api/prompts/pin", (req, res) => {
    res.json({
      ok: true,
      prompts: setPromptLiked(
        String(req.body?.text || ""),
        Boolean(req.body?.liked),
        req.body?.kind,
        ownerIdForRequest(req),
      ),
    });
  });

  app.post("/api/prompts/forget", (req, res) => {
    res.json({
      ok: true,
      prompts: forgetPrompts(
        [String(req.body?.text || "")],
        new Set(),
        req.body?.kind,
        ownerIdForRequest(req),
      ),
    });
  });

  app.post("/api/prompts/clear", (req, res) => {
    res.json({
      ok: true,
      prompts: clearPromptHistory(
        { keepLiked: req.body?.keepLiked !== false },
        req.body?.kind,
        ownerIdForRequest(req),
      ),
    });
  });
}
