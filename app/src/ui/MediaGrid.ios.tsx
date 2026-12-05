// Photos' grid: square crops 2 pt apart, three columns, sticky day headers and pinch to change
// density from one to six columns. The grid scales with the fingers and settles on the nearest
// column count when they lift.
import { useState } from "react";
import { FlatList, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { GestureDetector, usePinchGesture } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";

import { colours, type } from "@/theme";

import { useInsets } from "./insets";
import { InGrid } from "./MediaTile";
import type { Density, MediaGridProps } from "./types";

const GAP = 2;
const MIN = 1;
const MAX = 6;

export function useDensity(): Density {
  const [value, onChange] = useState(3);
  return { max: MAX, min: MIN, onChange, value };
}

type Row<T> = { items: T[]; key: string; title?: string };

/** Columns after a pinch: spreading the fingers enlarges the tiles, so fewer fit. */
const settle = (columns: number, scale: number) =>
  Math.min(MAX, Math.max(MIN, Math.round(columns / scale)));

export function MediaGrid<T>({
  columns,
  empty,
  header,
  keyOf,
  onColumnsChange,
  onEndReached,
  renderItem,
  sections,
}: MediaGridProps<T>) {
  const { width } = useWindowDimensions();
  const insets = useInsets();
  const scale = useSharedValue(1);
  const size = (width - GAP * (columns - 1)) / columns;
  const rows: Row<T>[] = [];
  const headers: number[] = [];
  for (const section of sections) {
    headers.push(rows.length);
    rows.push({ items: [], key: `${section.key}-title`, title: section.title });
    for (let at = 0; at < section.items.length; at += columns)
      rows.push({ items: section.items.slice(at, at + columns), key: `${section.key}-${at}` });
  }
  const pinch = usePinchGesture({
    onDeactivate: (event) => {
      onColumnsChange(settle(columns, event.scale));
      scale.value = withTiming(1, { duration: 160 });
    },
    onUpdate: (event) => {
      // The live scale stops where the density range ends.
      const lowest = columns / MAX;
      const highest = columns / MIN;
      scale.value = Math.min(highest, Math.max(lowest, event.scale));
    },
    runOnJS: true,
  });
  const live = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <InGrid.Provider value>
      <GestureDetector gesture={pinch}>
        {/* The list starts under the navigation bar, so sticky day headers stop beneath it;
            React Native's sticky headers ignore contentInset. */}
        <Animated.View style={[styles.frame, { marginTop: insets.top }, live]}>
          <FlatList
            contentContainerStyle={{ flexGrow: 1, paddingBottom: insets.bottom + 16 }}
            data={rows}
            keyExtractor={(row) => row.key}
            ListEmptyComponent={<>{empty}</>}
            ListHeaderComponent={<>{header}</>}
            onEndReached={onEndReached}
            onEndReachedThreshold={1}
            renderItem={({ item: row }) =>
              row.title ? (
                <Text style={styles.header}>{row.title}</Text>
              ) : (
                <View style={styles.row}>
                  {row.items.map((item) => (
                    <View key={keyOf(item)} style={{ height: size, width: size }}>
                      {renderItem(item)}
                    </View>
                  ))}
                </View>
              )
            }
            stickyHeaderIndices={headers.map((index) => index + 1)}
          />
        </Animated.View>
      </GestureDetector>
    </InGrid.Provider>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, transformOrigin: "top" },
  header: {
    ...type.headline,
    backgroundColor: colours.background,
    color: colours.text,
    paddingBottom: 8,
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  row: { flexDirection: "row", gap: GAP, marginBottom: GAP },
});
