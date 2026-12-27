import { useNavigate, useParams } from "@solidjs/router";
import { Loading, Show } from "solid-js";

import { leave } from "../../lib/back";
import { useStoryboard } from "../../queries/storyboard";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { closeScreen, Screen } from "../../ui/screen";
import { page } from "../shell/pages";
import { Board } from "./board";
import { Storyboards } from "./list";

/** The account's storyboards, or the one its address names, over the page it was opened from. */
export default function Storyboard() {
  const params = useParams();
  const navigate = useNavigate();
  // Back to where it opened from, else the page beneath it.
  const exit = () => leave(() => navigate(`/${page()}`, { replace: true }));
  const back = () => closeScreen(exit);
  return (
    <Screen
      label={params.id ? "Storyboard" : "Storyboards"}
      routed
      place={params.id ?? "all"}
      onClose={exit}
    >
      <Show
        when={params.id}
        keyed
        fallback={
          <Guard what="your storyboards">
            <Loading fallback={<LoadingState label="Loading Storyboards" />}>
              <Storyboards back={back} />
            </Loading>
          </Guard>
        }
      >
        {(id) => <Opened id={Number(id)} back={back} />}
      </Show>
    </Screen>
  );
}

function Opened(props: { id: number; back: () => void }) {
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
          {(b) => <Board storyboard={b()} back={props.back} />}
        </Show>
      </Loading>
    </Guard>
  );
}
