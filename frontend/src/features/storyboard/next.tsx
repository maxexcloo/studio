import { Match, Switch } from "solid-js";

import type { StoryboardStoryboard } from "../../api/types.gen";
import { useOpenViewer } from "../../app/viewer/viewer-link";
import { noop } from "../../queries/client/client";
import { Button } from "../../ui/buttons/button";
import { useMakeStills, useMakeVideo } from "./queries";
import { nextStep } from "./stills";

/** What a storyboard with shots needs next, as one filled button. */
export function Next(props: { storyboard: StoryboardStoryboard; onReview: () => void }) {
  const stills = useMakeStills();
  const video = useMakeVideo();
  const openViewer = useOpenViewer();
  const b = () => props.storyboard;
  const step = () => nextStep(b());
  return (
    <Switch>
      <Match when={step() === "stills" || step() === "drawing"}>
        <Button
          title="Make a still for each shot without one"
          pending={stills.isPending || step() === "drawing"}
          onClick={() => void stills.mutate({ id: b().id }).catch(noop)}
        >
          Make Stills
        </Button>
      </Match>
      <Match when={step() === "review"}>
        <Button title="Approve or redo each still" onClick={() => props.onReview()}>
          Review
        </Button>
      </Match>
      <Match when={step() === "video" || step() === "filming"}>
        <Button
          title="Make a clip from each still and join them in order"
          pending={video.isPending || step() === "filming"}
          onClick={() => void video.mutate({ id: b().id }).catch(noop)}
        >
          Make Video
        </Button>
      </Match>
      <Match when={step() === "watch"}>
        <Button
          title="Open the finished video"
          onClick={() => openViewer({ id: b().video!.id, kind: "video" })}
        >
          Watch
        </Button>
      </Match>
    </Switch>
  );
}
