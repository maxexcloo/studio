import { type QueryKey, useMutation, useQueryClient } from "@tanstack/react-query";

/**
 * A setting saved at once: `apply` shows it in `queryKey`'s cached data as it is made, a failure
 * restores what was there (and reports through the default notification), and Studio settles it:
 * a `run` that answers with the saved state writes it, one that answers nothing refetches.
 */
export function useSave<T, V>({
  queryKey,
  run,
  apply,
}: {
  queryKey: QueryKey;
  run: (value: V) => Promise<T | void>;
  apply: (data: T, value: V) => T;
}) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: run,
    onMutate: async (value) => {
      await client.cancelQueries({ queryKey });
      const previous = client.getQueryData<T>(queryKey);
      if (previous !== undefined) client.setQueryData<T>(queryKey, apply(previous, value));
      return previous;
    },
    onError: (_error, _value, previous) => client.setQueryData(queryKey, previous),
    onSuccess: (saved) =>
      saved === undefined
        ? client.invalidateQueries({ queryKey })
        : client.setQueryData(queryKey, saved),
  });
}
