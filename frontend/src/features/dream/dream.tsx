import { useNavigate } from "@solidjs/router";
import { Settings2, Sparkles, ArchiveRestore, Undo2, Pause, Play } from "lucide";
import { createEffect, Loading } from "solid-js";

import { documentScroller, scrollWithWindow } from "../../lib/document-scroll";
import { desktop } from "../../lib/viewport";
import { recordVisit, useDreamState, usePause } from "../../queries/dream";
import { hasPlugin, useMe } from "../../queries/settings";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu, MoreButton } from "../../ui/menu";
import { Page } from "../../ui/page";
import { Toolbar } from "../../ui/toolbar";
import { page, scrollers } from "../shell/pages";
import { DreamStatus, useStatusActions } from "./allocation";
import { AvoidSuggestion } from "./avoid-suggestion";
import { DeckFilters, DeckSort, KindMenu, undoLast } from "./deck-head";
import { DreamDeck } from "./dream-deck";
import { lastJudged } from "./state";

function DreamMenu() {
  const navigate = useNavigate();
  const me = useMe();
  const status = useStatusActions();
  const state = useDreamState();
  const pause = usePause();
  return (
    <>
      <Menu
        label="Dream"
        header={<DreamStatus />}
        trigger={(p) => <MoreButton {...p} />}
        items={[
          // Unless an administrator set whether Dream runs.
          ...(state.data.locked?.includes("paused")
            ? []
            : [
                {
                  label: state.data.paused ? "Resume" : "Pause",
                  icon: <Icon of={state.data.paused ? Play : Pause} class="fill-current" />,
                  onSelect: () => pause.mutate(!state.data.paused),
                },
              ]),
          {
            label: "Discards",
            description: "Results you passed.",
            icon: <Icon of={ArchiveRestore} />,
            onSelect: () => navigate("/dream-settings/discards"),
          },
          ...status.rows().filter((r) => r.label < "Settings"),
          {
            label: "Settings",
            description: "What Dream makes and how much.",
            icon: <Icon of={Settings2} />,
            onSelect: () => navigate("/settings/dream"),
          },
          ...(hasPlugin(me, "taste")
            ? [
                {
                  label: "Taste",
                  description: "What you like and avoid.",
                  icon: <Icon of={Sparkles} />,
                  onSelect: () => navigate("/dream-settings/taste"),
                },
              ]
            : []),
          ...status.rows().filter((r) => r.label > "Settings"),
          // The deck's bar, with its own Undo, hides once every card is reviewed.
          {
            label: "Undo",
            icon: <Icon of={Undo2} />,
            disabled: !lastJudged(),
            divider: true,
            onSelect: undoLast,
          },
        ]}
      />
      {status.confirm()}
    </>
  );
}

/** Dream: the deck to judge (`/dream`, and any address under it). */
export default function Dream() {
  let scroller!: HTMLDivElement;
  // Dream may mount ahead while hidden, so a visit is each time it shows.
  createEffect(
    () => page() === "dream",
    (shown) => void (shown && recordVisit()),
  );
  // On a phone the page scrolls with the window while it shows, as lib/document-scroll.ts sets out.
  createEffect(
    () => !desktop() && page() === "dream",
    (own) => {
      scrollers.set("dream", own ? documentScroller() : scroller);
      return own ? scrollWithWindow("page", "dream") : undefined;
    },
  );
  return (
    // Clips, so a card dragged down doesn't resize the page's scroll area every frame.
    <div class="flex h-full flex-col overflow-clip">
      <Page class="shrink-0">
        <Toolbar
          placed
          noun="Dream"
          start={<KindMenu />}
          filters={
            <Loading>
              <DeckFilters />
            </Loading>
          }
          sort={<DeckSort />}
          tools={
            <Loading>
              <DreamMenu />
            </Loading>
          }
        />
      </Page>
      <Loading>
        <AvoidSuggestion />
      </Loading>
      <div ref={scroller} class="flex min-h-0 flex-1 flex-col">
        <Loading fallback={<LoadingState label="Loading Dream" />}>
          <DreamDeck />
        </Loading>
      </div>
    </div>
  );
}
