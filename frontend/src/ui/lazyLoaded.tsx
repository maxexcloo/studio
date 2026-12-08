import { type ComponentType, lazy, useState } from "react";
import { reloadForChunk } from "studio-web/pwa";

/**
 * A component loaded on demand. Once `preload` has run it renders at once, where `lazy` alone would
 * still suspend on its first render, showing its fallback for a moment after preloading.
 */
export function lazyLoaded<Props extends object>(load: () => Promise<ComponentType<Props>>) {
  let loaded: ComponentType<Props> | undefined;
  const loadComponent = () => load().then((component) => (loaded = component));
  // A failed speculative load must not reload the current page.
  const preload = () => loadComponent().catch(() => {});
  const Lazy = lazy(() =>
    loadComponent()
      .then((component) => ({ default: component }))
      .catch((error: unknown) => {
        reloadForChunk();
        throw error;
      }),
  );
  function Loaded(props: Props) {
    const [Shown] = useState(() => loaded || Lazy);
    return <Shown {...props} />;
  }
  return [Loaded, preload] as const;
}
