import { Button } from "@mantine/core";
import { useLayoutEffect, useRef, useState } from "react";

import classes from "./MediaTile.module.css";

/**
 * A tile's picture from the first of `renditions` that loads. The previous picture stays until
 * the next decodes; past the last rendition it retries with backoff, then offers Retry, which
 * the tile places outside its button.
 */
export function useTilePicture({
  renditions,
  width,
  height,
  eager,
  retryLabel,
}: {
  renditions: string[];
  width: number;
  height: number;
  eager: boolean;
  /** Names Retry once the picture has failed; without it, a failed picture stays blank. */
  retryLabel?: string;
}) {
  const source = renditions[0];
  const [retry, setRetry] = useState({ source, count: 0 });
  const attempt = retry.source === source ? retry.count : 0;
  const last = renditions.length - 1;
  const url = renditions[Math.min(attempt, last)];
  const retries = Math.max(0, attempt - last);
  const failed = retries > 5;
  const timer = useRef(0);
  useLayoutEffect(() => () => window.clearTimeout(timer.current), [source, url, attempt]);
  const [shown, setShown] = useState<{ key: string; url: string }>();
  const loading = url && !failed ? { key: `${url}#${attempt}`, url } : undefined;
  const pictures = [shown, loading?.key === shown?.key ? undefined : loading].filter(
    (picture) => picture !== undefined,
  );
  const retryPicture = () => {
    const next = { source, count: attempt + 1 };
    if (attempt < last || retries >= 5) setRetry(next);
    else timer.current = window.setTimeout(() => setRetry(next), 1000 * 2 ** retries);
  };
  return {
    pictures: pictures.map((picture) => (
      <img
        key={picture.key}
        className={classes.media}
        data-loaded={picture.key === shown?.key || undefined}
        data-replacement={Boolean(shown && picture.key !== shown.key) || undefined}
        src={picture.url}
        alt=""
        width={width || 1024}
        height={height || 1024}
        loading={eager ? "eager" : "lazy"}
        fetchPriority={eager ? "high" : undefined}
        decoding="async"
        draggable={false}
        onLoad={(event) => {
          if (picture.key === shown?.key) return;
          const img = event.currentTarget;
          void img.decode().then(
            () => img.isConnected && setShown(picture),
            () => img.isConnected && retryPicture(),
          );
        }}
        onError={picture.key === loading?.key ? retryPicture : undefined}
      />
    )),
    retry: failed && retryLabel && (
      <Button
        className={classes.previewRetry}
        size="compact-xs"
        variant="default"
        aria-label={retryLabel}
        onClick={() => setRetry({ source, count: 0 })}
      >
        Retry
      </Button>
    ),
  };
}
