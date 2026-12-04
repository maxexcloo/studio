import { queryOptions } from "@tanstack/react-query";

import type {
  DownloadState,
  ImportRecord,
  ImportVision,
  LibraryItem,
  ProfileRow,
  ProfileStats,
  PromptInstruction,
  PromptStyleList,
} from "../../../../shared/library";
import { api } from "../../api";

/** The Library's model and LoRA catalogue, with the update check. */
export const catalogueQuery = queryOptions({
  queryKey: ["library"],
  queryFn: () =>
    api<{
      items: LibraryItem[];
      updates?: { checkedAt?: string; available: number };
      inventoryError?: string;
    }>("/api/library/items"),
});

/** The profiles, guides and guide bindings lists all sit under this key. */
export const definitionsKey = ["definition-list"];

export const editableProfilesQuery = queryOptions({
  queryKey: [...definitionsKey, "profile"],
  queryFn: () => api<{ profiles: ProfileRow[] }>("/api/profiles/editable"),
});

export const downloadsQuery = queryOptions({
  queryKey: ["library-downloads"],
  queryFn: () => api<DownloadState>("/api/models/downloads"),
});

/** Library › Imports' records, newest first. */
export const importsQuery = queryOptions({
  queryKey: ["imports"],
  queryFn: () => api<{ imports: ImportRecord[]; vision?: ImportVision }>("/api/library/imports"),
});

export const profileStatsQuery = queryOptions({
  queryKey: ["profile-stats"],
  queryFn: () => api<{ profiles: Record<string, ProfileStats> }>("/api/stats/profiles"),
});

export const promptStylesQuery = queryOptions({
  queryKey: [...definitionsKey, "prompt-styles"],
  queryFn: () => api<PromptStyleList>("/api/profiles/prompt-styles"),
});

export const promptInstructionsPath = "/api/profiles/prompt-instructions";
export const promptInstructionsQuery = queryOptions({
  queryKey: [...definitionsKey, "prompt-instructions"],
  queryFn: () =>
    api<{
      instructions: PromptInstruction[];
      /** What each variable reads like when Studio runs an instruction, for its preview. */
      examples: Record<string, string>;
    }>(promptInstructionsPath),
});
