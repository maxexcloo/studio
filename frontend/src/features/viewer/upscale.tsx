import { lazy, Loading, Show } from "solid-js";

import { comparingUpscale, setComparingUpscale } from "../gallery/upscales";

const Screen = lazy(() => import("./upscale-compare"));

export function UpscaleCompare() {
  return (
    <Show when={comparingUpscale()} keyed>
      {(s) => (
        <Loading>
          <Screen
            original={s.original}
            initialUpscale={s.upscale}
            onClose={() => setComparingUpscale()}
          />
        </Loading>
      )}
    </Show>
  );
}
