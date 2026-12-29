import { lazy } from "solid-js";

/** Fetched ahead by the shell while idle, so Filters opens without a loading state. */
export const FilterBody = lazy(() =>
  import("./filter-body").then((m) => ({ default: m.FilterBody })),
);
