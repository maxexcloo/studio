import { canAdmin } from "./access.js";
import { mayUseGenerationProfile } from "./account-policy.js";
import {
  deleteImportedWorkflow,
  detectWorkflowFormat,
  saveImportedWorkflow,
} from "./custom-workflows.js";
import { inferModels, offlineModelResult } from "./model/models.js";
import { requireAdmin } from "./route-access.js";
import { defaultWorkerId } from "./workers.js";
import {
  loadWorkflowPreferences,
  previewWorkflowImport,
  saveWorkflowPreferences,
  workflowSummaries,
} from "./workflow-catalogue.js";

/** The workflow list, imports and their removal. `loadComfyContext` is model/catalogue.js's. */
export function registerWorkflowRoutes(app, { loadComfyContext, profileObjectInfo }) {
  const comfyInfo = () =>
    loadComfyContext(defaultWorkerId()).then(
      ({ info }) => info,
      () => ({}),
    );

  /**
   * Ordinary accounts see only their permitted workflows, without server paths, delete handles or
   * when anyone last used them: last use is recorded across every account.
   */
  function workflowsForRequest(req, workflows) {
    if (!req.studioAccount || canAdmin(req)) return workflows;
    return workflows
      .filter((item) =>
        mayUseGenerationProfile(req.studioAccount, {
          id: item.profileId,
          family: item.family,
          uncensored: item.uncensored,
          aiDrafted: item.aiDrafted,
        }),
      )
      .map(({ path: _path, deleteId: _deleteId, lastUsedAt: _lastUsedAt, ...item }) => item);
  }
  const preferencesForRequest = (req, preferences) =>
    !req.studioAccount || canAdmin(req) ? { preferences } : {};

  app.get("/api/workflows", async (req, res) => {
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

  app.post("/api/workflows/import/preview", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const raw = req.body?.workflow || req.body;
    const info =
      detectWorkflowFormat(raw) === "studio-profile"
        ? await profileObjectInfo(raw.studio.kind).catch(() => ({}))
        : await comfyInfo();
    res.json({ ok: true, preview: previewWorkflowImport(raw, req.body?.filename || "", info) });
  });

  app.post("/api/workflows/import", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const raw = req.body?.workflow || req.body;
    // The review's own notes (the node list, what was guessed) aren't part of the workflow.
    const { nodes: _nodes, guessed: _guessed, ...metadata } = req.body?.metadata || {};
    const normalized =
      (Array.isArray(raw?.nodes) && Array.isArray(raw?.links)) || raw?.prompt
        ? {
            graph: previewWorkflowImport(raw, req.body?.filename || "", await comfyInfo()).graph,
            studio: metadata,
          }
        : raw;
    const workflow = saveImportedWorkflow(normalized, metadata);
    const { graph: _graph, ...summary } = workflow;
    res.json({ ok: true, workflow: summary });
  });

  app.delete("/api/workflows/:id", (req, res) => {
    if (!requireAdmin(req, res)) return;
    const result = deleteImportedWorkflow(req.params.id.replace(/^custom:/, ""));
    const preferences = loadWorkflowPreferences();
    delete preferences.lastUsed[`custom:${result.id}`];
    saveWorkflowPreferences(preferences);
    res.json(result);
  });
}
