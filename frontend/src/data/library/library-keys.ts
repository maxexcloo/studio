import { api } from "../../api/client.ts";
import type { AgentDownload } from "../../api/types.gen.ts";
import { queryOptions } from "../cache/options.ts";

/** A listing with `download` in place of the one it updates, or added first. */
export const withDownload = <T extends { downloads: AgentDownload[] | null }>(
  listing: T | undefined,
  download: AgentDownload,
): T | undefined =>
  listing && {
    ...listing,
    downloads: [download, ...(listing.downloads ?? []).filter((each) => each.id !== download.id)],
  };

/** Whether a download or a move between disks is still under way. */
export const transferring = (d: { state: string }) =>
  ["queued", "downloading", "checking", "copied"].includes(d.state);

/** Every Library query sits under one root, which the plugin's events refresh. */
export const libraryKeys = {
  all: ["plugin", "library"],
  duplicates: (kind: string) => ["plugin", "library", "duplicates", kind],
  files: ["plugin", "library", "files"],
  // Under files, so whatever refreshes the files listing refreshes this too.
  downloads: ["plugin", "library", "files", "downloads"],
  fleet: ["plugin", "library", "fleet"],
  /** The fleet entry Studio works out for a model file. */
  fleetSuggestion: (path?: string) => ["plugin", "library", "fleet", "suggest", path],
  fleetConfig: ["plugin", "library", "fleet", "config"],
  hub: (q: string, kind: string) => ["plugin", "library", "hub", q, kind],
  hubFiles: (repo: string, kind: string) => ["plugin", "library", "hub-files", repo, kind],
  items: (kind: string) => ["plugin", "library", "items", kind],
  loraInfo: (name: string, model: string | null) => ["plugin", "library", "lora-info", name, model],
  loraUsage: ["plugin", "library", "lora-usage"],
  loras: (model: string) => ["plugin", "library", "loras", model],
  models: ["plugin", "library", "models"],
  recipes: ["plugin", "library", "recipes"],
  templates: (kind: string) => ["plugin", "library", "templates", kind],
  versions: (kind: string, id: string) => ["plugin", "library", "versions", kind, id],
} as const;

/** Only the downloads in flight, which Activity shows; administrators only. */
export const downloadsQuery = () =>
  queryOptions({
    queryFn: () => api.request("GET /api/library/downloads"),
    queryKey: libraryKeys.downloads,
  });
