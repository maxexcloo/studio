import { directRoute } from "../domain/direct-route.ts";
import { migrateGalleryOutputIndexes } from "../gallery/output-index-migration.ts";
import type { adminRefusal as requireAdministrator } from "../http/route-access.ts";
import { logger } from "../runtime/crash-log.ts";

type MigrationResult = Record<string, unknown> & {
  applied?: boolean;
  conflicts?: readonly unknown[];
  failed?: readonly unknown[];
  refused?: string;
};
type MigrationResults = Record<string, MigrationResult>;
type MigrationStep = {
  name: string;
  online?: boolean;
  run(dataDir: string, options?: { apply: boolean }): MigrationResult | Promise<MigrationResult>;
  changes(plan: MigrationResult): number;
  reload?(dataDir: string): void | Promise<void>;
};

/**
 * The migrate-runtime steps, in the order they run, for the command (commands/migrate-runtime.ts)
 * and POST /api/maintenance/migrations. `changes(plan)` counts what a step's plan lists to do.
 * An `online` step may apply while Studio runs: no request writes between its read and its write
 * (each read and its write happen in one turn, or go through the server's own store), and `reload`
 * then makes the running server read what it wrote. Any other step writes state the server holds
 * and cannot reload, so it needs Studio stopped.
 */
// Applied steps are removed once the live data folder has them; Git history keeps them.
const steps: MigrationStep[] = [
  {
    name: "gallery-output-indexes-v1",
    online: true,
    run: migrateGalleryOutputIndexes,
    changes: (plan) => Number(plan.updates),
    reload: async () => (await import("../gallery/store.ts")).invalidateGallery(),
  },
];

const stopped =
  "Needs Studio stopped: run migrate-runtime against the data folder (CONFIGURATION.md, Data & Migrations).";

/**
 * Each step's plan, or with `apply` its result. `online`
 * (the running server) skips applying a step that isn't online-safe and has work, returning its
 * plan with `refused`.
 */
export async function runtimeMigrations(dataDir: string, { apply = false, online = false } = {}) {
  const results: MigrationResults = {};
  for (const step of steps) {
    try {
      if (apply && online && !step.online) {
        const plan = await step.run(dataDir);
        results[step.name] = step.changes(plan) ? { ...plan, refused: stopped } : plan;
        continue;
      }
      results[step.name] = await step.run(dataDir, { apply });
      if (apply && online && results[step.name].applied) await step.reload?.(dataDir);
    } catch (error) {
      throw new Error(`${step.name}: ${(error as Error).message}`, { cause: error });
    }
  }
  return results;
}

/** What the server log records of a run: per step its change count and outcome. */
function summary(results: MigrationResults, apply: boolean) {
  return (
    Object.entries(results)
      .map(([name, result]) => {
        const count = steps.find((step) => step.name === name)?.changes(result) ?? 0;
        const outcome = result.refused
          ? "refused (needs Studio stopped)"
          : result.conflicts?.length
            ? `${result.conflicts.length} conflicts`
            : apply && result.applied && count
              ? "applied"
              : count
                ? "planned"
                : "nothing to do";
        return `${name}: ${count} ${outcome}`;
      })
      .join("; ") || "no steps pending"
  );
}

/**
 * POST /api/maintenance/migrations, administrators only: `{ apply?: boolean }`. Without `apply`
 * it returns every step's plan; with it, it applies the online-safe steps against Studio's data
 * folder and refuses the others that have work. `{ ok, apply, steps: { <name>: result } }`.
 */
export function registerMigrationRoutes(
  app: object,
  {
    dataDir,
    adminRefusal,
    log = logger,
  }: {
    dataDir: string;
    adminRefusal: typeof requireAdministrator;
    log?: Pick<typeof logger, "info" | "warn">;
  },
) {
  directRoute(app, "POST", "/api/maintenance/migrations", async (account, { body }) => {
    const refused = adminRefusal(account);
    if (refused) return refused;
    const apply = body?.apply === true;
    try {
      const results = await runtimeMigrations(dataDir, { apply, online: true });
      log.info?.(`[migrations] ${apply ? "Apply" : "Dry run"}: ${summary(results, apply)}`);
      return { status: 200, payload: { ok: true, apply, steps: results } };
    } catch (error) {
      const { message } = error as Error;
      log.warn?.(`[migrations] ${apply ? "Apply" : "Dry run"} failed: ${message}`);
      return { status: 500, payload: { error: message } };
    }
  });
}
