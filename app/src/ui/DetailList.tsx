// Label and value rows divided by hairlines, as Photos' info panel lists a photo's details.
import { StyleSheet, Text, View } from "react-native";

import { colours, type } from "@/theme";

import type { DetailListProps } from "./types";

export function DetailList({ rows }: DetailListProps) {
  return (
    <View style={styles.list}>
      {rows.map(([label, value]) => (
        <View key={label} style={styles.row}>
          <Text style={styles.label}>{label}</Text>
          <Text selectable style={styles.value}>
            {value}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  label: { ...type.footnote, color: colours.muted },
  list: { paddingBottom: 24, paddingHorizontal: 16 },
  row: {
    borderTopColor: colours.border,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 2,
    paddingVertical: 10,
  },
  value: { ...type.subheadline, color: colours.text },
});
