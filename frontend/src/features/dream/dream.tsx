import { useNavigate } from "@solidjs/router";
import { Ellipsis, Gauge, Settings2, Sparkles, ArchiveRestore, Undo2 } from "lucide";
import { createEffect, Loading } from "solid-js";

import { documentScroller, scrollWithWindow } from "../../lib/document-scroll";
import { desktop } from "../../lib/viewport";
import { recordVisit } from "../../queries/dream";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Page } from "../../ui/page";
import { page, scrollers } from "../shell/pages";
import { DreamStatus } from "./allocation";
import { AvoidSuggestion } from "./avoid-suggestion";
import { KindSwitch, PauseToggle, undoLast } from "./deck-head";
import { Discards } from "./discards";
import { DreamDeck } from "./dream-deck";
import { DreamSettings } from "./settings-sheet";
import { lastJudged, prefs, setDiscardsOpen, setSettingsOpen, setStatusOpen } from "./state";

function DreamMenu() {
  const navigate = useNavigate();
  const me = useMe();
  return (
    <Menu
      label="Dream"
      trigger={(p) => (
        <Button {...p} variant="ghost" label="Dream Menu">
          <Icon of={Ellipsis} />
        </Button>
      )}
      items={[
        {
          label: "Discards…",
          description: "This week's discarded cards, to take back.",
          icon: <Icon of={ArchiveRestore} />,
          onSelect: () => setDiscardsOpen(true),
        },
        {
          label: "Settings…",
          description: "What Dream makes and how much.",
          icon: <Icon of={Settings2} />,
          onSelect: () => setSettingsOpen(true),
        },
        {
          label: "Status…",
          description: "What Dream is doing and today's use.",
          icon: <Icon of={Gauge} />,
          onSelect: () => setStatusOpen(true),
        },
        ...(hasPlugin(me, "taste")
          ? [
              {
                label: "Taste",
                description: "What you like and avoid, which Dream follows.",
                icon: <Icon of={Sparkles} />,
                onSelect: () => navigate("/library/taste"),
              },
            ]
          : []),
        // The deck's bar, with its own Undo, hides once every card is reviewed.
        {
          label: "Undo",
          description: "Takes back your last verdict.",
          icon: <Icon of={Undo2} />,
          disabled: !lastJudged(prefs.kind),
          divider: true,
          onSelect: undoLast,
        },
      ]}
    />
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
      <Page class="flex min-h-12 shrink-0 items-center gap-2 py-1">
        <Loading>
          <KindSwitch />
        </Loading>
        <span class="flex-1" />
        <Loading>
          <PauseToggle />
        </Loading>
        <Loading>
          <DreamMenu />
        </Loading>
      </Page>
      <Loading>
        <AvoidSuggestion />
      </Loading>
      <div ref={scroller} class="flex min-h-0 flex-1 flex-col">
        <Loading fallback={<LoadingState label="Loading Dream" />}>
          <DreamDeck />
        </Loading>
      </div>
      <DreamSettings />
      <DreamStatus />
      <Discards />
    </div>
  );
}
