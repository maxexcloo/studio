import { useNavigate, useParams } from "@solidjs/router";
import { Loading, Show } from "solid-js";

import { Guard } from "../../app/pages/guard";
import { page } from "../../app/pages/pages";
import { leave } from "../../lib/history/back";
import { Button } from "../../ui/buttons/button";
import { closeScreen, Screen } from "../../ui/layers/screen";
import { Empty, LoadingState } from "../../ui/marks/empty";
import { Board } from "./board";
import { useStoryboard } from "./queries";
import { Review } from "./review";

/** The storyboard its address names, over the page it was opened from. */
export default function Storyboard() {
  const params = useParams();
  const navigate = useNavigate();
  // Back to where it opened from, else the page beneath it.
  const exit = () => leave(() => navigate(`/${page()}`, { replace: true }));
  const back = () => closeScreen(exit);
  return (
    <Screen
      label="Storyboard"
      routed
      place={[params.id, params.view].filter(Boolean).join("/")}
      onClose={exit}
    >
      <Show when={params.id} keyed>
        {(id) => (
          <Opened
            id={Number(id)}
            review={params.view === "review"}
            back={back}
            onReviewed={() => leave(() => navigate(`/storyboard/${id}`, { replace: true }))}
          />
        )}
      </Show>
    </Screen>
  );
}

function Opened(props: {
  id: number;
  /** Its stills to approve, in place of its shots. */
  review: boolean;
  back: () => void;
  onReviewed: () => void;
}) {
  const storyboard = useStoryboard(() => props.id);
  const gone = (
    <Empty
      action={
        <Button variant="secondary" onClick={() => props.back()}>
          Close
        </Button>
      }
    >
      Storyboard Not Found
    </Empty>
  );
  return (
    <Guard what="the storyboard" gone={gone}>
      <Loading fallback={<LoadingState label="Loading Storyboard" />}>
        <Show when={storyboard.data} fallback={gone}>
          {(b) => (
            <Show when={props.review} fallback={<Board storyboard={b()} back={props.back} />}>
              <Review storyboard={b()} back={props.onReviewed} />
            </Show>
          )}
        </Show>
      </Loading>
    </Guard>
  );
}
