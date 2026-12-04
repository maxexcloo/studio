import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";

import { type CivitaiModelPage, type CivitaiSearch, civitaiPath } from "../../../../shared/civitai";
import { api } from "../../api";

/** Civitai's answers through Studio (backend/civitai/browse.ts), which caches them briefly too. */
export interface CivitaiPicture {
  url: string;
  thumbnailUrl: string;
  type: "image" | "video";
  width: number;
  height: number;
  settings?: Record<string, unknown>;
}
export interface CivitaiModelSummary {
  id: number;
  name: string;
  type: string;
  creator: string;
  baseModel: string;
  downloads: number;
  likes: number;
  /** Shown on civitai.red rather than civitai.com. */
  mature: boolean;
  image?: CivitaiPicture;
  installed?: boolean;
}
export interface CivitaiModel extends CivitaiModelSummary {
  description: string;
  tags: string[];
  versions: {
    id: number;
    name: string;
    baseModel: string;
    publishedAt: string;
    trainedWords: string[];
    bytes: number;
    installable: boolean;
    installed?: boolean;
    images: CivitaiPicture[];
  }[];
}
export interface CivitaiImage extends CivitaiPicture {
  id: number;
  creator: string;
  baseModel: string;
  likes: number;
  /** Shown on civitai.red rather than civitai.com. */
  mature: boolean;
  tags?: { id: number; name: string }[];
  /** The prompt and settings it was made with, where Civitai has them. */
  recipe: {
    prompt: string;
    negative: string;
    settings: Record<string, unknown>;
    warnings: string[];
  } | null;
}
interface Listing<Item> {
  items: Item[];
  nextCursor: string | null;
  installed?: Item[];
}

const fresh = 5 * 60_000;

export const civitaiEnumsQuery = queryOptions({
  queryKey: ["civitai", "enums"],
  queryFn: ({ signal }) => api<{ baseModels: string[] }>("/api/civitai/enums", { signal }),
  staleTime: Infinity,
});

/** Prompt search operates over the pages held by the remote listing query. */
export const civitaiListingPath = (page: CivitaiSearch) => civitaiPath({ ...page, prompt: "" });

export function civitaiListingQuery<Item extends CivitaiModelSummary | CivitaiImage>(
  page: CivitaiSearch,
) {
  const path = civitaiListingPath(page);
  return infiniteQueryOptions({
    queryKey: ["civitai", path],
    queryFn: ({ pageParam, signal }) => {
      const url = new URL(`/api/civitai${path}`, window.location.origin);
      if (pageParam) url.searchParams.set("cursor", pageParam);
      return api<Listing<Item>>(url.pathname + url.search, { signal });
    },
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: fresh,
  });
}

export const civitaiModelQuery = (page?: CivitaiModelPage) => {
  const path = page ? civitaiPath(page) : "/models/0";
  return queryOptions({
    queryKey: ["civitai", path],
    queryFn: ({ signal }) => api<{ model: CivitaiModel }>(`/api/civitai${path}`, { signal }),
    staleTime: fresh,
  });
};
