import type { Application, Request } from "express";

import { mayUseGenerationProfile } from "./account-policy.js";
import {
  deleteImportedWorkflow,
  isStudioProfile,
  saveImportedWorkflow,
} from "./custom-workflows.ts";
import type { RouteAccount } from "./domain/direct-route.ts";
import { canAdmin } from "./http/access.ts";
import { requireAdmin } from "./http/route-access.ts";
import { inferModels, offlineModelResult } from "./model/models.js";
import { defaultWorkerId } from "./workers.ts";
import {
  loadWorkflowPreferences,
  previewWorkflowImport,
  saveWorkflowPreferences,
  workflowSummaries,
} from "./workflow-catalogue.ts";

type WorkflowRequest<Params = Request["params"]> = Request<Params> & {
  studioAccount?: RouteAccount;
};
type WorkflowRouteOptions = {
  loadComfyContext: (backend: ReturnType<typeof defaultWorkerId>) => Promise<{
    info: Record<string, unknown>;
    stats: Record<string, unknown>;
  }>;
  profileObjectInfo: (kind?: string) => Promise<Record<string, unknown>>;
};

function submittedProfile(req: WorkflowRequest) {
  const raw = req.body?.workflow || req.body;
  if (!isStudioProfile(raw)) throw new Error("Choose a Studio model profile JSON file.");
  return raw;
}

/** The workflow list, imports and their removal. `loadComfyContext` is model/catalogue.js's. */
export function registerWorkflowRoutes(
  app: Pick<Application, "delete" | "get" | "post">,
  { loadComfyContext, profileObjectInfo }: WorkflowRouteOptions,
) {
  /**
   * Ordinary accounts see only their permitted workflows, without server paths, delete handles or
   * when anyone last used them: last use is recorded across every account.
   */
  function workflowsForRequest(
    req: WorkflowRequest,
    workflows: ReturnType<typeof workflowSummaries>,
  ) {
    if (!req.studioAccount || canAdmin(req)) return workflows;
    return workflows
      .filter((item) =>
        mayUseGenerationProfile(req.studioAccount, {
          id: item.profileId,
          family: item.family,
          uncensored: "uncensored" in item ? item.uncensored : undefined,
          aiDrafted: "aiDrafted" in item ? item.aiDrafted : undefined,
        }),
      )
      .map(({ path: _path, deleteId: _deleteId, lastUsedAt: _lastUsedAt, ...item }) => item);
  }
  const preferencesForRequest = (
    req: WorkflowRequest,
    preferences: ReturnType<typeof loadWorkflowPreferences>,
  ) => (!req.studioAccount || canAdmin(req) ? { preferences } : {});

  app.get("/api/workflows", async (req: WorkflowRequest, res) => {
    try {
      const { info, stats } = await loadComfyContext(defaultWorkerId()).catch(() => ({
        info: {},
        stats: {},
      }));
      const models = Object.keys(info || {}).length
        ? inferModels(info, stats)
        : offlineModelResult();
      const preferences = loadWorkflowPreferences();
      res.json({
        workflows: workflowsForRequest(
          req,
          workflowSummaries({ info, profiles: models.profiles, preferences }),
        ),
        ...preferencesForRequest(req, preferences),
      });
    } catch {
      const models = offlineModelResult();
      const preferences = loadWorkflowPreferences();
      res.json({
        workflows: workflowsForRequest(
          req,
          workflowSummaries({ info: {}, profiles: models.profiles, preferences }),
        ),
        ...preferencesForRequest(req, preferences),
      });
    }
  });

  app.post("/api/workflows/import/preview", async (req: WorkflowRequest, res) => {
    if (!requireAdmin(req, res)) return;
    const raw = submittedProfile(req);
    const info = await profileObjectInfo(raw.studio.kind).catch(() => ({}));
    res.json({ ok: true, preview: previewWorkflowImport(raw, req.body?.filename || "", info) });
  });

  app.post("/api/workflows/import", async (req: WorkflowRequest, res) => {
    if (!requireAdmin(req, res)) return;
    const raw = submittedProfile(req);
    // The review's own notes (the node list, what was guessed) aren't part of the workflow.
    const { nodes: _nodes, guessed: _guessed, ...metadata } = req.body?.metadata || {};
    const workflow = saveImportedWorkflow(raw, metadata);
    const { graph: _graph, ...summary } = workflow;
    res.json({ ok: true, workflow: summary });
  });

  app.delete("/api/workflows/:id", (req: WorkflowRequest<{ id: string }>, res) => {
    if (!requireAdmin(req, res)) return;
    const result = deleteImportedWorkflow(req.params.id.replace(/^custom:/, ""));
    const preferences = loadWorkflowPreferences();
    delete preferences.lastUsed[`custom:${result.id}`];
    saveWorkflowPreferences(preferences);
    res.json(result);
  });
}
