import { api } from "../../api/client.ts";
import type {
  AgentDownload,
  AgentFile,
  LibraryEntry,
  LibraryEntryVersion,
  LibraryFileListing,
  LibraryFleetFile,
  LibraryFleetModel,
  StudioResponse,
} from "../../api/types.gen.ts";
import { infiniteQueryOptions, queryOptions } from "./options.ts";

export type {
  AgentDownload,
  AgentFile,
  LibraryEntry,
  LibraryEntryVersion,
  LibraryFileListing,
  LibraryFleetFile,
  LibraryFleetModel,
};

/** A listing with `download` in place of the one it updates, or added first. */
export const withDownload = <T extends { downloads: AgentDownload[] | null }>(
  listing: T | undefined,
  download: AgentDownload,
): T | undefined =>
  listing && {
    ...listing,
    downloads: [download, ...(listing.downloads ?? []).filter((each) => each.id !== download.id)],
  };
type LibraryPage = StudioResponse<"GET /api/library/items/{kind}">;

/** Every Library query sits under one root, which the plugin's events refresh. */
export const libraryKeys = {
  all: ["plugin", "library"],
  duplicates: (kind: string) => ["plugin", "library", "duplicates", kind],
  files: ["plugin", "library", "files"],
  // Under files, so whatever refreshes the files listing refreshes this too.
  downloads: ["plugin", "library", "files", "downloads"],
  fleet: ["plugin", "library", "fleet"],
  fleetConfig: ["plugin", "library", "fleet", "config"],
  hub: (q: string, kind: string) => ["plugin", "library", "hub", q, kind],
  hubFiles: (repo: string, kind: string) => ["plugin", "library", "hub-files", repo, kind],
  items: (kind: string) => ["plugin", "library", "items", kind],
  loraInfo: (name: string, model: string | null) => ["plugin", "library", "lora-info", name, model],
  loraUsage: ["plugin", "library", "lora-usage"],
  loras: (model: string) => ["plugin", "library", "loras", model],
  models: ["plugin", "library", "models"],
  templates: (kind: string) => ["plugin", "library", "templates", kind],
  versions: (kind: string, id: string) => ["plugin", "library", "versions", kind, id],
} as const;

export const libraryQueries = {
  /** Records of `kind` that share a name, by that name; models and profiles only. */
  duplicates: (kind: string) =>
    queryOptions({
      queryFn: () => api.request("GET /api/library/duplicates/{kind}", { params: { kind } }),
      queryKey: libraryKeys.duplicates(kind),
    }),
  /** Only the downloads in flight, which Activity shows; administrators only. */
  downloads: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/library/downloads"),
      queryKey: libraryKeys.downloads,
    }),
  /** The model and LoRA files beside Radiance and the downloads in flight; administrators only. */
  files: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/library/files"),
      queryKey: libraryKeys.files,
    }),
  /** Radiance's fleet file entries with their states; administrators with studio-agent only. */
  fleet: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/library/fleet"),
      queryKey: libraryKeys.fleet,
    }),
  /** Radiance's raw fleet file (radiance.yaml) and its version; administrators with studio-agent only. */
  fleetConfig: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/library/fleet/config"),
      queryKey: libraryKeys.fleetConfig,
      staleTime: 0,
    }),
  /** Hugging Face repositories holding files Radiance loads, most downloaded first; LoRAs by their tag. */
  hub: (q: string, kind: string) =>
    queryOptions({
      queryFn: () => api.request("GET /api/library/huggingface", { query: { q, kind } }),
      queryKey: libraryKeys.hub(q, kind),
    }),
  /** A Hugging Face repository's files of weights with their sizes and links; a model's with the cards it needs. */
  hubFiles: (repo: string, kind: string) =>
    queryOptions({
      queryFn: () => api.request("GET /api/library/huggingface/files", { query: { repo, kind } }),
      queryKey: libraryKeys.hubFiles(repo, kind),
    }),
  items: (kind: string) =>
    infiniteQueryOptions({
      getNextPageParam: (page: LibraryPage) => page.nextCursor || undefined,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam }) =>
        api.request("GET /api/library/items/{kind}", {
          params: { kind },
          query: { after: pageParam },
        }),
      queryKey: libraryKeys.items(kind),
    }),
  /** Whether Radiance offers a LoRA for a model, and whether Studio manages it. */
  loraInfo: (name: string, model: string | null) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/library/loras/info", {
          query: { id: name, model: model ?? "" },
        }),
      queryKey: libraryKeys.loraInfo(name, model),
    }),
  /** How many of the account's results ran with each LoRA, and the newest of them. */
  loraUsage: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/library/loras/usage"),
      queryKey: libraryKeys.loraUsage,
    }),
  /** The LoRAs Radiance offers for a model. */
  loras: (model: string) =>
    queryOptions({
      queryFn: () => api.request("GET /api/library/loras", { query: { model } }),
      queryKey: libraryKeys.loras(model),
    }),
  /** Built-in and Library templates of one kind (Improve Prompt, Animate, change). */
  templates: (kind: string) =>
    queryOptions({
      queryFn: () => api.request("GET /api/library/templates/{kind}", { params: { kind } }),
      queryKey: libraryKeys.templates(kind),
    }),
  /** A record's saved versions, newest first, the current one included. */
  versions: (kind: string, id: string) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/library/versions/{kind}/{id...}", {
          params: { id, kind },
        }),
      queryKey: libraryKeys.versions(kind, id),
    }),
  /** Radiance's models with their Library records. */
  models: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/library/models"),
      queryKey: libraryKeys.models,
    }),
};
