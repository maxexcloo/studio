// Create's failed-runs line: how many runs failed, from Studio's failed list (including runs further
// down than the stream has loaded), with Retry All and Clear.
import { StyleSheet, Text, View } from "react-native";

import { useFailedJobs, useQueue } from "@/data/queue";
import { colours, type } from "@/theme";
import { Button } from "@/ui/Button";
import { confirm } from "@/ui/feedback";

export function FailedRuns() {
  const failed = useFailedJobs();
  const { clearFailed, retryFailed } = useQueue();
  const ids = failed.jobs.map((job) => job.id);
  if (ids.length === 0) return null;
  const clear = async () => {
    const message = "Failed runs leave Create and the queue.";
    if (await confirm({ confirm: "Clear", message, title: "Clear Failed Runs" }))
      clearFailed.mutate();
  };
  return (
    <View style={styles.row}>
      <Text style={styles.label}>
        {ids.length === 1
          ? "1 Failed Run"
          : `${ids.length}${failed.hasNextPage ? "+" : ""} Failed Runs`}
      </Text>
      <Button label="Clear" onPress={() => void clear()} size="sm" variant="plain" />
      <Button
        disabled={retryFailed.isPending}
        label="Retry All"
        onPress={() => retryFailed.mutate()}
        size="sm"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  label: { ...type.subheadline, color: colours.danger, flex: 1 },
  row: { alignItems: "center", flexDirection: "row", gap: 8 },
});
