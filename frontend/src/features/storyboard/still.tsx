import { Image } from "lucide";
import { Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoryboardShot } from "../../api/types.gen";
import { ready } from "../../queries/client";
import { usePreviews, useQueueJobs } from "../../queries/jobs";
import { GeneratingPreview } from "../../ui/generating-preview";
import { Icon } from "../../ui/icon";
import { Poster } from "../../ui/tile-media";
import { filming, making } from "./stills";

/** A shot's still, filling the positioned box that clips it, under the still or clip being made. */
export function Still(props: { shot: StoryboardShot }) {
  const busy = () => making(props.shot) || filming(props.shot);
  const id = () => (making(props.shot) ? props.shot.job : props.shot.clipJob)?.id ?? 0;
  const job = useQueueJobs((jobs) => jobs.find((j) => j.id === id()), busy);
  const previews = usePreviews(id, busy);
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
        {(still) => <Poster src={thumbUrl(still())} class="size-full object-cover" />}
      </Show>
      <Show when={busy()}>
        <GeneratingPreview src={previews()[0]} progress={ready(job)?.progress} />
      </Show>
    </>
  );
}
