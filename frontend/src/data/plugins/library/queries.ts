import { api } from "../../../api/client.ts";
import type {
  AgentDownload,
  AgentFile,
  LibraryEntry,
  LibraryEntryVersion,
  LibraryFileListing,
  LibraryFleetFile,
  LibraryFleetModel,
  LibraryProposal,
  StudioResponse,
} from "../../../api/types.gen.ts";
import { infiniteQueryOptions, queryOptions } from "../../cache/options.ts";

export type {
  AgentDownload,
  AgentFile,
  LibraryEntry,
  LibraryEntryVersion,
  LibraryFileListing,
  LibraryFleetFile,
  LibraryFleetModel,
  LibraryProposal,
};

/** The files listing with `download` in place of the one it updates, or added first. */
export const withDownload = (
  listing: LibraryFileListing | undefined,
  download: AgentDownload,
): LibraryFileListing | undefined =>
  listing && {
    ...listing,
    downloads: [download, ...(listing.downloads ?? []).filter((each) => each.id !== download.id)],
  };
export type LibraryPage = StudioResponse<"GET /api/plugins/library/items/{kind}">;

/** Every Library query sits under one root, which the plugin's events refresh. */
export const libraryKeys = {
  all: ["plugin", "library"],
  duplicates: (kind: string) => ["plugin", "library", "duplicates", kind],
  files: ["plugin", "library", "files"],
  fleet: ["plugin", "library", "fleet"],
  item: (kind: string, id: string) => ["plugin", "library", "item", kind, id],
  items: (kind: string) => ["plugin", "library", "items", kind],
  loraInfo: (name: string, model: string | null) => ["plugin", "library", "lora-info", name, model],
  loraRatings: ["plugin", "library", "lora-ratings"],
  loraUsage: ["plugin", "library", "lora-usage"],
  loras: (model: string) => ["plugin", "library", "loras", model],
  models: ["plugin", "library", "models"],
  personIdeas: (assetIds: number[]) => ["plugin", "library", "person-ideas", ...assetIds],
  proposals: ["plugin", "library", "proposals"],
  styles: (kind: string) => ["plugin", "library", "styles", kind],
  versions: (kind: string, id: string) => ["plugin", "library", "versions", kind, id],
} as const;

export const libraryQueries = {
  /** Records of `kind` that share a name, by that name; models and profiles only. */
  duplicates: (kind: string) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/library/duplicates/{kind}", { params: { kind }, signal }),
      queryKey: libraryKeys.duplicates(kind),
    }),
  /** The model and LoRA files beside Radiance and the downloads in flight; administrators only. */
  files: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/library/files", { signal }),
      queryKey: libraryKeys.files,
    }),
  /** Radiance's fleet file entries with their states; administrators with studio-agent only. */
  fleet: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/library/fleet", { signal }),
      queryKey: libraryKeys.fleet,
    }),
  item: (kind: string, id: string) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/library/items/{kind}/{id...}", {
          params: { id, kind },
          signal,
        }),
      queryKey: libraryKeys.item(kind, id),
    }),
  items: (kind: string) =>
    infiniteQueryOptions({
      getNextPageParam: (page: LibraryPage) => page.nextCursor || undefined,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam, signal }) =>
        api.request("GET /api/plugins/library/items/{kind}", {
          params: { kind },
          query: { after: pageParam },
          signal,
        }),
      queryKey: libraryKeys.items(kind),
    }),
  /** Whether Radiance offers a LoRA for a model, and whether Studio manages it. */
  loraInfo: (name: string, model: string | null) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/library/loras/info", {
          query: { id: name, model: model ?? "" },
          signal,
        }),
      queryKey: libraryKeys.loraInfo(name, model),
    }),
  /** The account's starred and hidden LoRAs. */
  loraRatings: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/library/loras/ratings", { signal }),
      queryKey: libraryKeys.loraRatings,
    }),
  /** How many of the account's results ran with each LoRA, and the newest of them. */
  loraUsage: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/library/loras/usage", { signal }),
      queryKey: libraryKeys.loraUsage,
    }),
  /** The LoRAs Radiance offers for a model. */
  loras: (model: string) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/library/loras", { query: { model }, signal }),
      queryKey: libraryKeys.loras(model),
    }),
  /** Proposed changes to shared records: an account's own, or every one for administrators. */
  proposals: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/library/proposals", { signal }),
      queryKey: libraryKeys.proposals,
    }),
  /** Built-in and Library styles of one kind (Improve Prompt, Animate, change). */
  styles: (kind: string) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/library/styles/{kind}", { params: { kind }, signal }),
      queryKey: libraryKeys.styles(kind),
    }),
  /** A record's saved versions, newest first, the current one included. */
  versions: (kind: string, id: string) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/library/versions/{kind}/{id...}", {
          params: { id, kind },
          signal,
        }),
      queryKey: libraryKeys.versions(kind, id),
    }),
  /** Radiance's models with their Library presets. */
  models: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/library/models", { signal }),
      queryKey: libraryKeys.models,
    }),
};
