// One variant's result in a comparison: the media with the gallery's actions and ratings, plus
// Winner, or the run's progress or failure while it has no media.
import { StyleSheet, View } from "react-native";
import { useMediaItem } from "studio-web";
import type { CompareVariant } from "studio-web/types";

import { useMediaActions } from "@/actions";
import { ratingOf, tileOf } from "@/data/media";
import { Caption } from "@/ui/Caption";
import { MediaTile } from "@/ui/MediaTile";

export type VariantResult = { mediaId?: number; variant: CompareVariant };

export function VariantTile({
  onWinner,
  result,
  shape,
  winner,
}: {
  onWinner: (mediaId: number | null) => void;
  result: VariantResult;
  /** Square side by side; the media's own shape when scrolling. */
  shape: "natural" | "square";
  winner: boolean;
}) {
  const { mediaId, variant } = result;
  const item = useMediaItem(mediaId ?? 0).data;
  const actions = useMediaActions();
  const name = variant.label || variant.model;
  const label = winner ? `Winner · ${name}` : name;
  const status =
    mediaId === undefined
      ? variant.status === "failed" || variant.status === "cancelled" || variant.error
        ? { failed: true, label: variant.error || "Failed" }
        : { label: "Running", progress: variant.progress / 100 }
      : item
        ? undefined
        : { label: "Loading" };
  return (
    <View style={styles.result}>
      <View
        style={{
          aspectRatio: shape === "natural" && item?.width ? item.width / item.height : 1,
        }}
      >
        <MediaTile
          actions={
            item && mediaId !== undefined
              ? [
                  {
                    icon: "check",
                    key: "winner",
                    onPress: () => onWinner(winner ? null : mediaId),
                    selected: winner,
                    title: winner ? "Clear Winner" : "Pick as Winner",
                  },
                  ...actions.mediaActions(item),
                ]
              : []
          }
          href={
            mediaId === undefined
              ? undefined
              : { params: { id: String(mediaId) }, pathname: "/viewer/[id]" }
          }
          media={item && tileOf(item)}
          onRate={item && ((value) => actions.rate(item, value))}
          rating={item && ratingOf(item)}
          status={status}
          style={StyleSheet.absoluteFill}
          zoom={mediaId === undefined ? undefined : String(mediaId)}
        />
      </View>
      <Caption lines={1} text={label} />
    </View>
  );
}

const styles = StyleSheet.create({
  result: { gap: 6 },
});
