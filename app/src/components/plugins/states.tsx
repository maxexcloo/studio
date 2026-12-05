// A browsed list's empty, loading and failed states, kept visually distinct.
import { Empty } from "@/ui/Empty";
import { Loading } from "@/ui/Loading";

type List = { isError: boolean; isPending: boolean; refetch: () => unknown };

export function ListState({
  list,
  noun,
  onClear,
}: {
  list: List;
  noun: string;
  onClear?: () => void;
}) {
  if (list.isPending) return <Loading />;
  if (list.isError)
    return (
      <Empty
        action={{ key: "retry", onPress: () => void list.refetch(), title: "Retry" }}
        failed
        title={`Could not load ${noun}.`}
      />
    );
  return (
    <Empty
      action={onClear && { key: "clear", onPress: onClear, title: "Clear Filters" }}
      title={`No ${noun}.`}
    />
  );
}

/** Asks for the next page unless one is already on its way. */
export const nextPageOf =
  (list: { fetchNextPage: () => unknown; hasNextPage: boolean; isFetchingNextPage: boolean }) =>
  () => {
    if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
  };
