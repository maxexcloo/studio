import { useNavigate } from "@solidjs/router";
import { ArchiveRestore, FolderKanban, Lightbulb, Settings2, Sparkles, Undo2 } from "lucide";
import { createEffect, Loading } from "solid-js";

import { documentScroller, scrollWithWindow } from "../../lib/document-scroll";
import { SHORTCUTS } from "../../lib/shortcuts";
import { desktop } from "../../lib/viewport";
import { recordVisit } from "../../queries/dream";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu, MoreButton } from "../../ui/menu";
import { group } from "../../ui/menu-items";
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
  return (
    <>
      <Menu
        label="Dream"
        header={<DreamStatus />}
        trigger={(p) => <MoreButton {...p} />}
        items={[
          {
            label: "Discards",
            description: "Results you passed.",
            icon: <Icon of={ArchiveRestore} />,
            onSelect: () => navigate("/dream-settings/discards"),
          },
          {
            label: "Projects",
            description: "What Dream works towards.",
            icon: <Icon of={FolderKanban} />,
            onSelect: () => navigate("/dream-settings/projects"),
          },
          {
            label: "Suggestions",
            description: "Changes Dream proposes.",
            icon: <Icon of={Lightbulb} />,
            onSelect: () => navigate("/dream-settings/suggestions"),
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
          ...group(status.rows()),
          {
            label: "Settings",
            description: "What Dream makes and how much.",
            icon: <Icon of={Settings2} />,
            divider: true,
            onSelect: () => navigate("/settings/dream"),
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
          start={
            <>
              <KindMenu />
              <Button
                variant="ghost"
                label="Undo"
                keys={SHORTCUTS.Deck.undo.keys}
                disabled={!lastJudged()}
                onClick={undoLast}
              >
                <Icon of={Undo2} />
              </Button>
            </>
          }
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
