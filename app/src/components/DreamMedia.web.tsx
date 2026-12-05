// One Dream result filling its card: a still, or a muted looping video over its thumbnail.
import { filePath, thumbPath } from "@/data/media";

export function DreamMedia({ id, kind }: { id: number; kind: string }) {
  const thumb = thumbPath({ id });
  return kind === "video" ? (
    <video
      autoPlay
      className="absolute inset-0 size-full object-cover"
      loop
      muted
      playsInline
      poster={thumb}
      src={filePath({ id })}
    />
  ) : (
    <img alt="" className="absolute inset-0 size-full object-cover" src={filePath({ id })} />
  );
}
