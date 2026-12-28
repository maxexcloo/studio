import { Image } from "lucide";
import { Show } from "solid-js";

import { displayUrl, thumbUrl } from "../../api/media";
import type { StoryboardShot } from "../../api/types.gen";
import { ready } from "../../queries/client";
import { usePreviews, useQueueJobs } from "../../queries/jobs";
import { GeneratingPreview } from "../../ui/generating-preview";
import { Icon } from "../../ui/icon";
import { Poster } from "../../ui/tile-media";
import { making } from "./stills";

/** A shot's still, filling the positioned box that clips it, under the one being made in its place. */
export function Still(props: { shot: StoryboardShot; large?: boolean }) {
  const job = useQueueJobs(
    (jobs) => jobs.find((j) => j.id === props.shot.job?.id),
    () => making(props.shot),
  );
  const previews = usePreviews(
    () => props.shot.job?.id ?? 0,
    () => making(props.shot),
  );
  return (
    <>
      <Show
        when={props.shot.still}
        fallback={
          <Show when={!making(props.shot)}>
            <span class="absolute inset-0 grid place-items-center text-muted">
              <Icon of={Image} class="size-5" />
            </span>
          </Show>
        }
      >
        {(still) => (
          <Poster
            src={props.large ? displayUrl(still()) : thumbUrl(still())}
            class={["size-full", props.large ? "object-contain" : "object-cover"].join(" ")}
          />
        )}
      </Show>
      <Show when={making(props.shot)}>
        <GeneratingPreview
          src={previews()[0]}
          progress={ready(job)?.progress}
          showSpinner={props.large}
        />
      </Show>
    </>
  );
}
