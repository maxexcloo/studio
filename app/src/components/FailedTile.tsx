// A failed run among Gallery's media: its error on a failed wash, with Retry on the tile and in its
// menu, and selectable with the media so several retry together.
import { StyleSheet } from "react-native";
import type { StoreJob } from "studio-web/types";

import { timeLabel } from "@/data/media";
import { useQueue } from "@/data/queue";
import { MediaTile } from "@/ui/MediaTile";
import type { MediaTileProps } from "@/ui/types";

import { reportOutcomes } from "./outcomes";

export function FailedTile({
  job,
  selection,
}: {
  job: StoreJob;
  selection: MediaTileProps["selection"];
}) {
  const { retry } = useQueue();
  const retryRun = () =>
    retry.mutate([job.id], {
      onSuccess: (outcomes) => void reportOutcomes(outcomes, 1, "retried"),
    });
  return (
    <MediaTile
      actions={[{ icon: "retry", key: "retry", onPress: retryRun, title: "Retry" }]}
      badge={timeLabel(job.createdAt)}
      selection={selection}
      status={{ failed: true, label: job.error || "Generation failed", onRetry: retryRun }}
      style={StyleSheet.absoluteFill}
    />
  );
}
