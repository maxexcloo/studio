// The gallery's Unfinished Work: runs still going, and queued ones too when the account asks, as a
// row of tiles above the grid with their live previews and progress. Off unless chosen in Settings.
import { ScrollView, StyleSheet, View } from "react-native";
import { type FeedEntry, useFeed } from "studio-web";

import { MediaTile } from "@/ui/MediaTile";
import type { MediaTileProps } from "@/ui/types";

const SIZE = 120;

function tile({ job, phase, previews, progress }: FeedEntry): MediaTileProps {
  const preview = previews[0];
  return {
    actions: [],
    href: "/create",
    ...(preview
      ? { media: { id: `${job.id}`, kind: "image", thumb: preview.url, title: job.prompt ?? "" } }
      : {}),
    status: {
      label: phase === "running" ? "Generating" : "Waiting",
      progress: phase === "running" ? progress / 100 : undefined,
    },
  };
}

export default function UnfinishedWork({ show }: { show: string | undefined }) {
  const feed = useFeed();
  const phases = show === "queued" ? ["running", "queued"] : show === "running" ? ["running"] : [];
  const entries = feed.entries.filter((entry) => phases.includes(entry.phase));
  if (entries.length === 0) return null;
  return (
    <ScrollView
      contentContainerStyle={styles.row}
      horizontal
      showsHorizontalScrollIndicator={false}
    >
      {entries.map((entry) => (
        <View key={entry.job.id} style={styles.tile}>
          <MediaTile {...tile(entry)} style={StyleSheet.absoluteFill} />
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: { gap: 8, paddingHorizontal: 12, paddingVertical: 8 },
  tile: { height: SIZE, width: SIZE },
});
