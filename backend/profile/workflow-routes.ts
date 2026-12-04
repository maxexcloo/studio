import type { Application, Request } from "express";

import { mayUseGenerationProfile } from "../account/account-policy.ts";
import type { RouteAccount } from "../domain/direct-route.ts";
import {
  deleteImportedWorkflow,
  isStudioProfile,
  saveImportedWorkflow,
} from "../generation/custom-workflows.ts";
import { canAdmin } from "../http/access.ts";
import { requireAdmin } from "../http/route-access.ts";
import type { createModelCatalogue } from "../model/catalogue.ts";
import { defaultWorkerId } from "../runtime/workers.ts";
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
  catalogueModels: ReturnType<typeof createModelCatalogue>["catalogueModels"];
  loadComfyContext: ReturnType<typeof createModelCatalogue>["loadComfyContext"];
  profileObjectInfo: (kind?: string) => Promise<Record<string, unknown>>;
};

function submittedProfile(req: WorkflowRequest) {
  const raw = req.body?.workflow || req.body;
  if (!isStudioProfile(raw)) throw new Error("Choose a Studio model profile JSON file.");
  return raw;
}

/** The workflow list, imports and their removal. */
export function registerWorkflowRoutes(
  app: Pick<Application, "delete" | "get" | "post">,
  { catalogueModels, loadComfyContext, profileObjectInfo }: WorkflowRouteOptions,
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
    const models = await catalogueModels().catch(() => null);
    const onlineWorkers = models?.workers
      ?.filter((worker) => worker.available)
      .map((worker) => worker.id);
    const comfy = defaultWorkerId();
    const context = onlineWorkers?.includes(comfy)
      ? await loadComfyContext(comfy).catch(() => null)
      : null;
    const preferences = loadWorkflowPreferences();
    res.json({
      workflows: workflowsForRequest(
        req,
        workflowSummaries({
          profiles: models?.profiles,
          info: context?.info,
          onlineWorkers,
          preferences,
        }),
      ),
      ...preferencesForRequest(req, preferences),
    });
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
