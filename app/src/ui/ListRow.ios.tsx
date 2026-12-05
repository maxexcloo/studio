// A plain list row: headline and trailing detail over a one-line subheadline, as Messages lists
// conversations, with a context menu on long press.
import { StyleSheet, Text, View } from "react-native";

import { colours, type } from "@/theme";

import { LinkMenu } from "./LinkMenu";
import type { ListRowProps } from "./types";

export function ListRow({ actions, detail, href, subtitle, title }: ListRowProps) {
  return (
    <LinkMenu actions={actions} href={href} label={title} style={styles.row}>
      <View style={styles.top}>
        <Text dynamicTypeRamp="headline" numberOfLines={1} style={styles.title}>
          {title}
        </Text>
        {detail && (
          <Text dynamicTypeRamp="footnote" style={styles.detail}>
            {detail}
          </Text>
        )}
      </View>
      {subtitle && (
        <Text dynamicTypeRamp="subheadline" numberOfLines={1} style={styles.subtitle}>
          {subtitle}
        </Text>
      )}
    </LinkMenu>
  );
}

const styles = StyleSheet.create({
  detail: { ...type.footnote, color: colours.muted },
  row: {
    borderBottomColor: colours.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 2,
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  subtitle: { ...type.subheadline, color: colours.muted },
  title: { ...type.headline, color: colours.text, flex: 1 },
  top: { alignItems: "baseline", flexDirection: "row", gap: 8 },
});
