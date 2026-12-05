// One Dream result filling its card: a still, or a muted looping video (expo-video) over its thumbnail.
import { Image } from "expo-image";
import { useVideoPlayer, VideoView } from "expo-video";
import { StyleSheet } from "react-native";
import { mediaSource } from "studio-web";

import { filePath, thumbPath } from "@/data/media";

function Video({ id }: { id: number }) {
  const player = useVideoPlayer(mediaSource(filePath({ id })), (each) => {
    each.loop = true;
    each.muted = true;
    each.play();
  });
  return (
    <VideoView
      contentFit="cover"
      nativeControls={false}
      player={player}
      style={StyleSheet.absoluteFill}
    />
  );
}

export function DreamMedia({ id, kind }: { id: number; kind: string }) {
  return (
    <>
      <Image
        contentFit="cover"
        placeholder={mediaSource(thumbPath({ id }))}
        source={mediaSource(kind === "video" ? thumbPath({ id }) : filePath({ id }))}
        style={StyleSheet.absoluteFill}
      />
      {kind === "video" && <Video id={id} />}
    </>
  );
}
