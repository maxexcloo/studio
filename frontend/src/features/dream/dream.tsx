import { useNavigate } from "@solidjs/router";
import { Ellipsis, Gauge, Settings2, Sparkles, ArchiveRestore } from "lucide";
import { createEffect, Loading } from "solid-js";

import { documentScroller, scrollWithWindow } from "../../lib/document-scroll";
import { desktop } from "../../lib/viewport";
import { recordVisit } from "../../queries/dream";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Page } from "../../ui/page";
import { page, scrollers } from "../shell/pages";
import { DreamStatus } from "./allocation";
import { KindSwitch, PauseToggle } from "./deck-head";
import { Discards } from "./discards";
import { DreamDeck } from "./dream-deck";
import { DreamSettings } from "./settings-sheet";
import { setDiscardsOpen, setSettingsOpen, setStatusOpen } from "./state";

function DreamMenu() {
  const navigate = useNavigate();
  return (
    <Menu
      trigger={(p) => (
        <Button {...p} variant="ghost" label="Dream Menu">
          <Icon of={Ellipsis} />
        </Button>
      )}
      items={[
        {
          label: "Dream Settings…",
          icon: <Icon of={Settings2} />,
          onSelect: () => setSettingsOpen(true),
        },
        {
          label: "Dream Discards…",
          icon: <Icon of={ArchiveRestore} />,
          onSelect: () => setDiscardsOpen(true),
        },
        {
          label: "Dream Status…",
          icon: <Icon of={Gauge} />,
          onSelect: () => setStatusOpen(true),
        },
        {
          label: "Dream Taste",
          icon: <Icon of={Sparkles} />,
          onSelect: () => navigate("/library/taste"),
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
      <Page class="flex h-12 shrink-0 items-center gap-2">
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
