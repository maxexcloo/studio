import type { Express, Request } from "express";

import { animateProfile } from "../domain/animate-profile.ts";
import { type RouteAccount, directRoute } from "../domain/direct-route.ts";
import { defaultSides } from "../domain/generation-defaults.ts";
import { makesSound } from "../prompting/prompt-animate.ts";
import { logger } from "../runtime/crash-log.ts";
import { step } from "../runtime/event-loop.ts";
import {
  type createModelCatalogue,
  familyLabels,
  modelsForAccount,
  withPreferredDefaults,
} from "./catalogue.ts";

/** The catalogue for the browser (/api/models) and Animate's model choice. `catalogue` is model/catalogue.ts. */
type Catalogue = ReturnType<typeof createModelCatalogue>;
type ModelRequest = Request & { studioAccount?: RouteAccount };
type Models =
  | Awaited<ReturnType<Catalogue["catalogueModels"]>>
  | ReturnType<Catalogue["unavailableModels"]>;

export function registerModelRoutes(app: Express, { catalogue }: { catalogue: Catalogue }) {
  directRoute(app, "GET", "/api/models", async (account, { query }) => {
    const req = { studioAccount: account };
    // The account's catalogue, with Studio's defaults (Settings › Where Work Runs).
    const forAccount = (models: Models) =>
      catalogue.withFailing(withPreferredDefaults(modelsForAccount(models, req)));
    try {
      // MCP submissions reuse backend metadata; the studio's rescan stays fresh.
      const { models } = await step("models: workers", () =>
        catalogue.mediaModels(query.cached !== "1"),
      );
      return {
        status: 200,
        payload: {
          ...(await step("models: account", () => forAccount(models))),
          familyLabels,
        },
      };
    } catch (error) {
      // Workers that do not answer are part of the catalogue; only no worker at all falls back
      // here. Anything else is a bug, not an offline worker.
      if (!(error as { noWorker?: boolean } | null)?.noWorker) {
        logger.error("Models catalogue failed", error);
        return {
          status: 500,
          payload: { error: error instanceof Error ? error.message : String(error) },
        };
      }
      return {
        status: 200,
        payload: {
          ...forAccount(catalogue.unavailableModels()),
          familyLabels,
        },
      };
    }
  });

  // Every Animate surface asks this before queuing or staging, so it shows the model that will run:
  // Animate's profile for the account (animate-profile.ts), from its catalogue, whether a local video
  // worker answered, and the side Studio's default video model runs on.
  app.get("/api/animate/profile", async (req: ModelRequest, res) => {
    try {
      const models = modelsForAccount(await catalogue.catalogueModels(), req);
      const videos = defaultSides(models.profiles).video;
      const choice = animateProfile(models.profiles || [], {
        defaultId: models.defaults?.videoModel,
        profileId: typeof req.query.profileId === "string" ? req.query.profileId : undefined,
        preferRadiance: true,
        localRunning: models.backends?.video?.available !== false,
        localParked: models.backends?.video?.parked === true,
        prefer: videos.cloud ? "cloud" : "local",
        preferred: videos,
        width: Number(req.query.width),
        height: Number(req.query.height),
      });
      const { profile, cloud, size, offers } = choice;
      res.json({
        profileId: profile.id,
        label: profile.label || profile.id,
        cloud,
        sound: makesSound(profile),
        size,
        offers,
        note: "note" in choice ? choice.note : undefined,
      });
    } catch (error) {
      res.status(409).json({
        error: error instanceof Error ? error.message : String(error),
        offers: (error as { offers?: unknown } | null)?.offers,
      });
    }
  });
}
