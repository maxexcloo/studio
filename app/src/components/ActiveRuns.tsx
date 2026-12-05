// Create's active-runs line: how many runs are generating and waiting, with Stop All, which cancels
// every one of them after a confirmation.
import { StyleSheet, Text, View } from "react-native";

import { useRunControls } from "@/data/runs";
import { colours, type } from "@/theme";
import { Button } from "@/ui/Button";
import { confirm } from "@/ui/feedback";

export default function ActiveRuns({ running, waiting }: { running: number[]; waiting: number }) {
  const { stopAll } = useRunControls();
  const total = running.length + waiting;
  const stop = async () => {
    const ok = await confirm({
      cancel: "Keep Running",
      confirm: "Stop All",
      message: `${total === 1 ? "The run" : `All ${total} runs`} still generating or waiting will stop.`,
      title: "Stop All Runs",
    });
    if (ok) stopAll.mutate(running);
  };
  return (
    <View style={styles.row}>
      <Text style={styles.label}>
        {[running.length && `${running.length} Generating`, waiting && `${waiting} Waiting`]
          .filter(Boolean)
          .join(" · ")}
      </Text>
      <Button
        disabled={stopAll.isPending}
        label="Stop All"
        onPress={() => void stop()}
        size="sm"
        tone="danger"
        variant="plain"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  label: { ...type.subheadline, color: colours.muted, flex: 1 },
  row: { alignItems: "center", flexDirection: "row", gap: 8 },
});
