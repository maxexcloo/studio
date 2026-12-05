// Create's failed-runs line: how many runs failed, from Studio's failed list (including runs further
// down than the stream has loaded), with Retry All and Clear.
import { StyleSheet, Text, View } from "react-native";

import { useFailedJobs, useQueue } from "@/data/queue";
import { colours, type } from "@/theme";
import { Button } from "@/ui/Button";

import { clearFailedRuns } from "./clearFailed";
import { reportOutcomes } from "./outcomes";

export default function FailedRuns() {
  const failed = useFailedJobs();
  const { clearFailed, retryFailed } = useQueue();
  const count = failed.jobs.length;
  if (count === 0) return null;
  return (
    <View style={styles.row}>
      <Text style={styles.label}>
        {count === 1 ? "1 Failed Run" : `${count}${failed.hasNextPage ? "+" : ""} Failed Runs`}
      </Text>
      <Button
        disabled={clearFailed.isPending}
        label="Clear"
        onPress={() => void clearFailedRuns(clearFailed.mutate)}
        size="sm"
        variant="plain"
      />
      <Button
        disabled={retryFailed.isPending}
        label="Retry All"
        onPress={() =>
          retryFailed.mutate(undefined, {
            onSuccess: (outcomes) =>
              void reportOutcomes(outcomes, outcomes?.length ?? 0, "retried", "Retrying"),
          })
        }
        size="sm"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  label: { ...type.subheadline, color: colours.danger, flex: 1 },
  row: { alignItems: "center", flexDirection: "row", gap: 8 },
});
