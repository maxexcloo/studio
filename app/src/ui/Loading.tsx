// The first load of a screen: the system activity indicator (ProgressView on iPhone, a spinner on
// the web) centred in the content, while the shell stays in place.
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { colours } from "@/theme";

export function Loading() {
  return (
    <View style={styles.centre}>
      <ActivityIndicator accessibilityLabel="Loading" color={colours.muted} />
    </View>
  );
}

const styles = StyleSheet.create({
  centre: { alignItems: "center", flex: 1, justifyContent: "center", minHeight: 280 },
});
