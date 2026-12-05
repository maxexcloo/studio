// One run of the Create stream. The newest run shows its results large and whole; older runs keep
// to a compact row of thumbnails. Results fill in from a muted wash with live previews and
// progress; a failed run is one row with its error and Retry.
import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { api, type FeedEntry, queries, useCancelJob } from "studio-web";

import { useMediaActions } from "@/actions";
import { aspectRatio, sizeLabel } from "@/compose/size";
import { thumbPath } from "@/data/media";
import { colours, columnWidth, type } from "@/theme";
import { Button } from "@/ui/Button";
import { Caption } from "@/ui/Caption";
import { MediaTile } from "@/ui/MediaTile";
import { Menu } from "@/ui/Menu";
import type { Action, MediaTileProps } from "@/ui/types";
import { usePhone } from "@/ui/useWide";

const STATUS: Partial<Record<FeedEntry["phase"], string>> = {
  cancelling: "Cancelling",
  placeholder: "Sending",
  queued: "Queued",
  running: "Generating",
};

/** "Krea 2 Turbo · 2:3 · 1K · 4 Images", with the live status first while it runs. */
function caption({ job, phase, progress }: FeedEntry, name: string, held = false) {
  const summary = job.requestSummary;
  const count = job.kind === "video" ? 1 : (summary?.count ?? job.resultIds?.length ?? 1);
  const noun = job.kind === "video" ? "Video" : count === 1 ? "Image" : "Images";
  const status = held && phase === "queued" ? "Held" : STATUS[phase];
  const live =
    status && `${status}${phase === "running" && progress ? ` · ${Math.round(progress)}%` : ""}`;
  return [live, name, summary?.size && sizeLabel(summary.size), `${count} ${noun}`]
    .filter(Boolean)
    .join(" · ");
}

function useRetry() {
  return useMutation({
    mutationFn: (id: number) =>
      api.request("POST /api/jobs/{id}/retry", { params: { id: String(id) } }),
  });
}

/** A failed or cancelled run: the prompt, one line of why, and Retry. */
function Stopped({ actions, entry }: { actions: Action[]; entry: FeedEntry }) {
  const retry = useRetry();
  const { job, phase } = entry;
  return (
    <View style={styles.stopped}>
      <View style={styles.flex}>
        <Text numberOfLines={1} style={styles.prompt}>
          {job.prompt || "Untitled Run"}
        </Text>
        <Caption
          lines={1}
          text={phase === "failed" ? entry.error || "Generation failed" : "Cancelled"}
          tone={phase === "failed" ? "danger" : undefined}
        />
      </View>
      {job.retryable && (
        <Button
          disabled={retry.isPending}
          label="Retry"
          onPress={() => retry.mutate(job.id)}
          size="sm"
        />
      )}
      <RunMenu actions={actions} />
    </View>
  );
}

/** The run's ⋯, when there is anything to do beyond its own buttons. */
const RunMenu = ({ actions }: { actions: Action[] }) =>
  actions.length ? (
    <Menu actions={actions} icon="more" iconOnly label="Run" variant="icon" />
  ) : null;

type RunProps = {
  /** Queue actions for the run's ⋯, such as Run Next. */
  actions: Action[];
  entry: FeedEntry;
  /** Whether the run's group is held, from the one queue state Create reads. */
  held: boolean;
  lead: boolean;
  name: string;
  /** Holds or resumes the run's group; undefined while a change is in flight. */
  onHold: ((held: boolean) => void) | undefined;
};

export function Run({ actions, entry, held, lead, name, onHold }: RunProps) {
  const phone = usePhone();
  const window = useWindowDimensions();
  const cancel = useCancelJob();
  const { mediaActions } = useMediaActions();
  const { job, mediaIds, phase, previews } = entry;
  // The newest run's items carry their actions; older runs open in the viewer.
  const list = useInfiniteQuery({
    ...queries.media({ set: job.setId || String(job.id) }),
    enabled: lead && phase === "done",
  });
  const items = list.data?.pages.flatMap((page) => page.items ?? []) ?? [];
  if (phase === "failed" || phase === "cancelled")
    return <Stopped actions={actions} entry={entry} />;

  const done = phase === "done";
  const count = done
    ? mediaIds.length
    : job.kind === "video"
      ? 1
      : (job.requestSummary?.count ?? 1);
  const ratio = aspectRatio(job.requestSummary?.size, job.kind === "video" ? 16 / 9 : 1);
  const width = Math.min(window.width - 32, columnWidth);
  // Lead results fit whole within most of the screen; compact ones are small squares.
  const columns = lead ? (count === 1 ? 1 : 2) : 0;
  const leadHeight = Math.min(
    width / (columns || 1) / ratio,
    window.height * (count === 1 ? 0.7 : 0.4),
  );
  const box = lead
    ? { height: leadHeight, width: leadHeight * ratio }
    : { height: phone ? 72 : 96, width: phone ? 72 : 96 };

  const tile = (index: number) => {
    const id = mediaIds[index];
    const preview = previews.find((each) => each.index === index);
    const item = items.find((each) => each.id === id);
    const props: MediaTileProps = {
      actions: item ? mediaActions(item) : [],
      style: StyleSheet.absoluteFill,
    };
    if (done && id !== undefined) {
      props.media = {
        id: String(id),
        kind: job.kind === "video" ? "video" : "image",
        thumb: thumbPath({ id }),
        title: job.prompt ?? "",
      };
      props.href = {
        params: { id: String(id), set: job.setId || String(job.id) },
        pathname: "/viewer/[id]",
      };
      props.zoom = String(id);
    } else {
      if (preview)
        props.media = { id: `${job.id}-${index}`, kind: "image", thumb: preview.url, title: "" };
      props.status = {
        label: (held && phase === "queued" ? "Held" : STATUS[phase]) ?? "Waiting",
        progress: phase === "running" ? entry.progress / 100 : undefined,
      };
    }
    return (
      <View key={index} style={box}>
        <MediaTile {...props} />
      </View>
    );
  };

  const cancellable = phase === "queued" || phase === "running";
  const cancelAction: Action = {
    key: "cancel",
    onPress: () => cancel.mutate(job.id),
    title: "Cancel",
  };
  return (
    <View style={styles.run}>
      <View style={styles.head}>
        <View style={styles.flex}>
          <Text numberOfLines={lead ? 3 : 1} style={styles.title}>
            {job.prompt || "Untitled Run"}
          </Text>
          <Text numberOfLines={1} style={styles.meta}>
            {caption(entry, name, held)}
          </Text>
          {/* Studio ran the job somewhere else, such as locally once the cloud limit was reached. */}
          {job.fallback && <Caption text={job.fallback} />}
        </View>
        {phase === "queued" && (
          <Button
            disabled={!onHold}
            label={held ? "Resume" : "Hold"}
            onPress={() => onHold?.(!held)}
            size="sm"
            variant="plain"
          />
        )}
        {cancellable && (
          <Button
            label={cancelAction.title}
            onPress={cancelAction.onPress}
            size="sm"
            variant="plain"
          />
        )}
        <RunMenu actions={actions} />
      </View>
      <View style={[styles.grid, lead && styles.lead]}>
        {Array.from({ length: Math.max(count, 1) }, (_, index) => tile(index))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, gap: 2, minWidth: 0 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
  head: { alignItems: "center", flexDirection: "row", gap: 8 },
  lead: { justifyContent: "center" },
  meta: { ...type.footnote, color: colours.muted },
  prompt: { ...type.subheadline, color: colours.text },
  run: { gap: 10 },
  stopped: { alignItems: "center", flexDirection: "row", gap: 12 },
  title: { ...type.headline, color: colours.text },
});
