import type { QueryFunction, QueryKey } from "@tanstack/solid-query";

/**
 * A shared query's options that answer `fallback` under their own key while `asks` is false, so a
 * reader inside `<Loading>` never waits on a disabled query and the answer never reaches the real key.
 */
export const gated = <T, F>(
  options: { queryKey: QueryKey; queryFn?: QueryFunction<T, never> | symbol },
  asks: boolean,
  fallback: F,
) => ({
  queryKey: asks ? options.queryKey : [...options.queryKey, "off"],
  queryFn: ((context) =>
    asks ? (options.queryFn as QueryFunction<T>)(context) : fallback) as QueryFunction<T | F>,
});
