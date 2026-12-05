// Dream results by day: each tile badged with its verdict, opening the viewer on its media.
import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { StyleSheet } from "react-native";

import { CHOICE_LABELS, type Result } from "@/data/dreamViews";
import { dayLabel, thumbPath } from "@/data/media";
import { Empty } from "@/ui/Empty";
import { Loading } from "@/ui/Loading";
import { MediaGrid } from "@/ui/MediaGrid";
import { MediaTile } from "@/ui/MediaTile";
import type { Action, GridSection } from "@/ui/types";
import { useDensity } from "@/ui/useDensity";

const BADGES: Record<string, string> = { ...CHOICE_LABELS, failed: "Failed" };

function byDay(results: Result[]) {
  const days: GridSection<Result>[] = [];
  for (const result of results) {
    const title = result.at ? dayLabel(result.at) : "Earlier";
    const last = days.at(-1);
    if (last?.title === title) last.items.push(result);
    else days.push({ items: [result], key: `${title}:${days.length}`, title });
  }
  return days;
}

export function ResultGrid({
  actions = () => [],
  empty,
  header,
  list,
  results,
}: {
  actions?: (result: Result) => Action[];
  empty: string;
  header?: ReactNode;
  list: Pick<
    UseInfiniteQueryResult,
    "fetchNextPage" | "hasNextPage" | "isError" | "isFetchingNextPage" | "isPending" | "refetch"
  >;
  results: Result[];
}) {
  const density = useDensity();
  const more = () => {
    if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
  };
  return (
    <MediaGrid<Result>
      columns={density.value}
      empty={
        list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <Empty
            action={{ key: "retry", onPress: () => void list.refetch(), title: "Retry" }}
            failed
            title="Could not load."
          />
        ) : (
          <Empty icon="dream" title={empty} />
        )
      }
      header={header}
      keyOf={(result) => result.key}
      onColumnsChange={density.onChange}
      onEndReached={more}
      renderItem={(result) => (
        <MediaTile
          actions={actions(result)}
          badge={
            [
              result.choice && (BADGES[result.choice] ?? result.choice),
              result.review !== undefined && `${result.review}/10`,
            ]
              .filter(Boolean)
              .join(" · ") || undefined
          }
          href={{ params: { id: String(result.media) }, pathname: "/viewer/[id]" }}
          media={{
            id: String(result.media),
            kind: result.kind,
            thumb: thumbPath({ id: result.media }),
            title: result.title,
          }}
          style={StyleSheet.absoluteFill}
          zoom={String(result.media)}
        />
      )}
      sections={byDay(results)}
    />
  );
}
