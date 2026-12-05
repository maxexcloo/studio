// Comparisons: every comparison, newest first, with search, a rating filter, sort and the
// archive. Each row opens its comparison and carries the same actions as its page.
import { router } from "expo-router";
import { useState } from "react";
import { FlatList, StyleSheet } from "react-native";

import { type ComparisonFilter, summaryOf, useComparisons } from "@/data/compare";
import { dayLabel } from "@/data/media";
import { useSettled } from "@/data/settled";
import { columnWidth } from "@/theme";
import { Empty } from "@/ui/Empty";
import { Header } from "@/ui/Header";
import { useInsets } from "@/ui/insets";
import { ListRow } from "@/ui/ListRow";
import { Loading } from "@/ui/Loading";
import { Screen } from "@/ui/Screen";

import { useComparisonActions } from "./comparisonActions";

const RATINGS: [string, string, string][] = [
  ["", "Any Rating", "No comparisons."],
  ["like", "Liked", "No liked comparisons."],
  ["dislike", "Disliked", "No disliked comparisons."],
  ["neutral", "Unrated", "No unrated comparisons."],
];

export default function ComparisonList() {
  const insets = useInsets();
  const [query, setQuery] = useState("");
  const [rating, setRating] = useState("");
  const [oldest, setOldest] = useState(false);
  const [archived, setArchived] = useState(false);
  const q = useSettled(query.trim());
  const filter: ComparisonFilter = {
    ...(q ? { q } : {}),
    ...(rating ? { rating } : {}),
    ...(oldest ? { sort: "oldest" } : {}),
    ...(archived ? { archived: "true" } : {}),
  };
  const list = useComparisons(filter);
  const actionsOf = useComparisonActions();
  const noun = archived ? "archived comparisons" : "comparisons";
  const emptyTitle = q
    ? "No matches."
    : archived
      ? `No ${noun}.`
      : (RATINGS.find(([value]) => value === rating)?.[2] ?? "No comparisons.");

  return (
    <Screen>
      <Header
        large
        menu={{
          actions: [
            ...RATINGS.map(([value, title]) => ({
              key: `rating-${value}`,
              onPress: () => setRating(value),
              selected: rating === value,
              title,
            })),
            {
              icon: "sort",
              key: "sort",
              onPress: () => setOldest(!oldest),
              title: oldest ? "Newest First" : "Oldest First",
            },
            {
              icon: "trash",
              key: "archived",
              onPress: () => setArchived(!archived),
              selected: archived,
              title: "Show Archived",
            },
          ],
          icon: "filter",
          label: "Filter",
        }}
        search={{ onChange: setQuery, placeholder: "Search Comparisons", value: query }}
        title={archived ? "Archived Comparisons" : "Comparisons"}
      />
      <FlatList
        contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 24 }]}
        contentInsetAdjustmentBehavior="automatic"
        data={list.items}
        keyboardDismissMode="on-drag"
        keyExtractor={(comparison) => String(comparison.id)}
        ListEmptyComponent={
          list.isPending ? (
            <Loading />
          ) : list.isError ? (
            <Empty
              action={{ key: "retry", onPress: () => void list.refetch(), title: "Retry" }}
              failed
              title="Comparisons could not load."
            />
          ) : (
            <Empty icon="compare" title={emptyTitle} />
          )
        }
        onEndReached={() =>
          list.hasNextPage && !list.isFetchingNextPage && void list.fetchNextPage()
        }
        renderItem={({ item: comparison }) => (
          <ListRow
            actions={[
              {
                key: "open",
                onPress: () =>
                  router.push({ params: { id: String(comparison.id) }, pathname: "/compare/[id]" }),
                title: "Open",
              },
              ...actionsOf(comparison),
            ]}
            detail={dayLabel(comparison.createdAt)}
            href={{ params: { id: String(comparison.id) }, pathname: "/compare/[id]" }}
            subtitle={
              comparison.status === "running"
                ? `${summaryOf(comparison)} · Running`
                : comparison.status === "failed"
                  ? `${summaryOf(comparison)} · Failed`
                  : summaryOf(comparison)
            }
            title={comparison.title || comparison.prompt}
          />
        )}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  list: { alignSelf: "center", flexGrow: 1, maxWidth: columnWidth, width: "100%" },
});
