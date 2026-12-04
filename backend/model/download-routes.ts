import { type RouteRun, directRoute } from "../domain/direct-route.ts";
import { adminRefusal } from "../http/route-access.ts";
import { libraryDownload } from "../library/downloads.ts";
import { defaultWorkerId } from "../runtime/workers.ts";
import { catalogueDownload } from "./catalogue-downloads.ts";
import type { createModelCatalogue } from "./catalogue.ts";
import { cancelDownload, discardDownload, downloadState, startDownload } from "./downloads.ts";
import { dedicatedModelLibrary, modelLibraryUrl, refreshWorkerModels } from "./worker-models.ts";

export function registerModelDownloadRoutes(
  app: object,
  { loadComfyContext }: Pick<ReturnType<typeof createModelCatalogue>, "loadComfyContext">,
) {
  // Use the current Model Library inventory, or its last known files while it is unavailable.
  const route = (
    method: string,
    path: string,
    run: (...args: [...Parameters<RouteRun>, reachable: boolean]) => ReturnType<RouteRun>,
  ) =>
    directRoute(app, method, path, async (account, input) => {
      const reachable =
        Boolean(modelLibraryUrl()) &&
        (await refreshWorkerModels()
          .then(() => true)
          .catch(() => false));
      return run(account, input, reachable);
    });
  const unreachable = () => ({
    status: 409,
    payload: {
      error: dedicatedModelLibrary()
        ? "The Model Library service is unavailable. Try again when it reconnects."
        : "ComfyUI isn't running, so it can't receive downloads. Start it in Settings › Workers.",
    },
  });

  route("GET", "/api/models/downloads", () => ({
    status: 200,
    payload: { ok: true, ...downloadState() },
  }));

  // Catalogue files and provider previews resolved on the server are accepted
  // by ID; this route never accepts a browser-supplied download address.
  route("POST", "/api/models/downloads", async (account, { body }, reachable) => {
    const refused = adminRefusal(account);
    if (refused) return refused;
    if (!reachable) return unreachable();
    const spec = catalogueDownload(body?.id) || libraryDownload(String(body?.id || ""));
    if (!spec) return { status: 400, payload: { error: "Unknown file." } };
    try {
      const download = await startDownload(spec);
      // Already on disk: rescan now so the model page catches up without another click.
      if (download?.already)
        await loadComfyContext(defaultWorkerId(), { force: true }).catch(() => null);
      return { status: 200, payload: { ok: true, download, ...downloadState() } };
    } catch (error) {
      return {
        status: 400,
        payload: { error: error instanceof Error ? error.message : String(error) },
      };
    }
  });

  route("POST", "/api/models/downloads/cancel", async (account, { body }, reachable) => {
    const refused = adminRefusal(account);
    if (refused) return refused;
    const id = String(body?.id || "");
    const spec = body?.discard ? catalogueDownload(id) || libraryDownload(id) : null;
    if (spec && !reachable) return unreachable();
    try {
      if (spec) await discardDownload(spec);
      else cancelDownload(id);
      return { status: 200, payload: { ok: true, ...downloadState() } };
    } catch (error) {
      return {
        status: 400,
        payload: { error: error instanceof Error ? error.message : String(error) },
      };
    }
  });
}
