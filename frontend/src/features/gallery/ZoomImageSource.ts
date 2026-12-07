import {
  type ImgHTMLAttributes,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/**
 * The picture a zoomable image shows: `src`, or `original` once zoom passes the copy's pixels,
 * swapped in only once decoded, at the size it rests at, with its loading and failure states.
 * The thumbnail placeholder sets the shape until the image loads.
 */
export function useZoomSource({
  mediaId,
  src,
  original,
  alt,
  width,
  height,
  placeholder,
  referrerPolicy,
  onDisplayed,
}: {
  mediaId?: string;
  src: string;
  original?: string;
  alt: string;
  width?: number;
  height?: number;
  placeholder?: string;
  referrerPolicy?: ImgHTMLAttributes<HTMLImageElement>["referrerPolicy"];
  onDisplayed?: () => void;
}) {
  const image = useRef<HTMLImageElement>(null);
  const [size, setSize] = useState({ width: width || 1, height: height || 1 });
  const [loading, setLoading] = useState(true);
  const [displayed, setDisplayed] = useState({ src, mediaId, alt });
  const displayedSrc = displayed.src;
  const [switching, setSwitching] = useState(false);
  const [versionFailed, setVersionFailed] = useState(false);
  const [versionRetry, setVersionRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  // The original zoom has needed: it stays once loaded, and a version change starts from its copy.
  const [sharpened, setSharpened] = useState<string>();
  useEffect(() => setSharpened(undefined), [mediaId]);
  const wanted = original && sharpened === original ? original : src;
  function dimensions(node: HTMLImageElement) {
    const { naturalWidth: w, naturalHeight: h } = node;
    // A copy stands in at its original's recorded size, so Actual Size and the percentage hold.
    const scale =
      original &&
      node.getAttribute("src") !== original &&
      width &&
      height &&
      Math.abs(width / height - w / h) < 0.01
        ? Math.max(1, width / w)
        : 1;
    return { width: Math.round(w * scale), height: Math.round(h * scale) };
  }
  function show(node: HTMLImageElement, src: string) {
    setSize(dimensions(node));
    setDisplayed({ src, mediaId, alt });
    setFailed(false);
    setLoading(false);
  }

  const showDecoded = useEffectEvent(show);
  const settle = useEffectEvent(() => {
    if (displayed.mediaId !== mediaId) setDisplayed({ src: wanted, mediaId, alt });
    setSwitching(false);
    setVersionFailed(false);
    if (image.current?.naturalWidth) setFailed(false);
  });
  useEffect(() => {
    if (wanted === displayedSrc) return settle();
    let current = true;
    const replacement = new window.Image();
    setSwitching(true);
    setVersionFailed(false);
    if (referrerPolicy) replacement.referrerPolicy = referrerPolicy;
    replacement.src = wanted;
    void replacement
      .decode()
      .then(() => {
        if (current) showDecoded(replacement, wanted);
      })
      .catch(() => {
        if (current) setVersionFailed(true);
      })
      .finally(() => {
        if (current) setSwitching(false);
      });
    return () => {
      current = false;
    };
  }, [wanted, displayedSrc, versionRetry, mediaId, referrerPolicy]);
  // A picture already decoded (the viewer keeps its neighbours so) shows in the first frame.
  useLayoutEffect(() => {
    if (wanted === displayedSrc) return;
    const ready = new window.Image();
    if (referrerPolicy) ready.referrerPolicy = referrerPolicy;
    ready.src = wanted;
    if (ready.complete && ready.naturalWidth) showDecoded(ready, wanted);
  }, [wanted, displayedSrc, mediaId, referrerPolicy]);
  useEffect(() => {
    if (!loading && !failed && mediaId && displayed.mediaId === mediaId) onDisplayed?.();
  }, [loading, failed, mediaId, displayed.mediaId, onDisplayed]);
  // Sharpening is quiet: the copy stays in view until the original has decoded, and stays if it fails.
  const sharpening = wanted !== src;
  const waitingForVersion =
    switching && !sharpening && (failed || loading || displayed.mediaId === mediaId);

  function loaded(node: HTMLImageElement) {
    setFailed(false);
    if (loading) setSize(dimensions(node));
    setLoading(false);
  }
  // A cached image shows in the first frame rather than after its load event.
  const loadedEarly = useEffectEvent(loaded);
  useLayoutEffect(() => {
    if (image.current?.complete && image.current.naturalWidth) loadedEarly(image.current);
  }, [displayedSrc]);
  // The placeholder takes its own shape (the gallery has it decoded already), so a recorded size
  // that differs from the picture never stretches it before the image loads.
  useLayoutEffect(() => {
    if (!loading || !placeholder) return;
    const thumbnail = new window.Image();
    const adopt = () => {
      const { naturalWidth: w, naturalHeight: h } = thumbnail;
      if (!w || !h || image.current?.naturalWidth) return;
      if (width && height && Math.abs(width / height - w / h) < 0.01) return;
      const scale = Math.max(width || 0, height || 0) / Math.max(w, h) || 1;
      setSize({ width: Math.round(w * scale), height: Math.round(h * scale) });
    };
    thumbnail.onload = adopt;
    thumbnail.src = placeholder;
    if (thumbnail.complete) adopt();
    return () => {
      thumbnail.onload = null;
    };
  }, [loading, placeholder, width, height]);

  return {
    image,
    size,
    loading,
    failed,
    displayed,
    switching,
    versionFailed,
    sharpening,
    waitingForVersion,
    loaded,
    fail: () => {
      setFailed(true);
      setLoading(false);
    },
    retry: () => setVersionRetry((value) => value + 1),
    /** Zoom has passed the shown copy's pixels. */
    sharpen: (scale: number) => {
      const shown = image.current?.naturalWidth;
      if (original && shown && scale * size.width > shown) setSharpened(original);
    },
  };
}
