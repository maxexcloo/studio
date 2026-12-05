// One comparison: its variants side by side or one under another, each with the gallery's
// ratings and Winner, then Recreate in Composer and Compare Again. Split needs a compare-slider
// primitive and is not offered yet.
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { type Comparison, summaryOf, useCompareActions, useComparison } from "@/data/compare";
import { Button } from "@/ui/Button";
import { Caption } from "@/ui/Caption";
import { Empty } from "@/ui/Empty";
import { tap } from "@/ui/feedback";
import { Header } from "@/ui/Header";
import { useInsets } from "@/ui/insets";
import { Loading } from "@/ui/Loading";
import { Screen } from "@/ui/Screen";
import { Segmented } from "@/ui/Segmented";
import { useWide } from "@/ui/useWide";

import { useComparisonActions } from "./comparisonActions";
import { useRecreate } from "./recreate";
import { type VariantResult, VariantTile } from "./VariantTile";

type Layout = "scroll" | "side";

/** Each variant's results, or the variant alone while it has none. */
const resultsOf = (comparison: Comparison): VariantResult[] =>
  (comparison.variants ?? []).flatMap((variant) =>
    variant.mediaIds?.length
      ? variant.mediaIds.map((mediaId) => ({ mediaId, variant }))
      : [{ variant }],
  );

export default function ComparisonPage() {
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const insets = useInsets();
  const wide = useWide();
  const comparison = useComparison(id);
  const { winner } = useCompareActions();
  const actionsOf = useComparisonActions();
  const recreate = useRecreate();
  const [layout, setLayout] = useState<Layout>("side");
  const [recreating, setRecreating] = useState(false);
  const data = comparison.data;

  if (!data)
    return (
      <Screen>
        <Header title="Comparison" />
        {comparison.isError ? (
          <Empty
            action={{ key: "retry", onPress: () => void comparison.refetch(), title: "Retry" }}
            failed
            title="The comparison could not load."
          />
        ) : (
          <Loading />
        )}
      </Screen>
    );

  const results = resultsOf(data);
  const archived = data.archivedAt !== undefined;
  const pick = (mediaId: number | null) => {
    tap();
    winner.mutate({ id, mediaId });
  };
  const toComposer = () => {
    setRecreating(true);
    void recreate(id).finally(() => setRecreating(false));
  };
  // Side by side fits every variant in a row on desktop and two a row on phones.
  const across = wide ? Math.min(results.length, 4) : 2;

  return (
    <Screen>
      <Header
        menu={{ actions: actionsOf(data), icon: "more", label: "Comparison" }}
        title={data.title || "Comparison"}
      />
      <ScrollView
        contentContainerStyle={[styles.page, { paddingBottom: insets.bottom + 24 }]}
        contentInsetAdjustmentBehavior="automatic"
      >
        <Caption lines={2} text={`${summaryOf(data)} · ${data.prompt}`} />
        <View style={styles.bar}>
          <Segmented
            label="Compare Layout"
            onChange={(value) => setLayout(value as Layout)}
            options={[
              { label: "Side by Side", value: "side" },
              { label: "Scroll", value: "scroll" },
            ]}
            value={layout}
          />
        </View>
        <View style={layout === "side" ? styles.grid : styles.column}>
          {results.map((result) => (
            <View
              key={`${result.variant.position}-${result.mediaId ?? "run"}`}
              style={layout === "side" ? { width: `${100 / across}%` } : undefined}
            >
              <View style={layout === "side" ? styles.cell : undefined}>
                <VariantTile
                  onWinner={pick}
                  result={result}
                  shape={layout === "side" ? "square" : "natural"}
                  winner={result.mediaId !== undefined && result.mediaId === data.winnerId}
                />
              </View>
            </View>
          ))}
        </View>
        {!archived && (
          <View style={styles.actions}>
            <Button
              disabled={recreating}
              icon="create"
              label="Recreate in Composer"
              onPress={toComposer}
              variant="bordered"
            />
          </View>
        )}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  actions: { alignItems: "center", flexDirection: "row", gap: 8, justifyContent: "center" },
  bar: { alignItems: "center" },
  cell: { padding: 4 },
  column: { alignSelf: "center", gap: 16, maxWidth: 820, width: "100%" },
  grid: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -4 },
  page: { alignSelf: "center", gap: 16, maxWidth: 1600, padding: 12, width: "100%" },
});
