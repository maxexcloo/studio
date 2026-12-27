import { useNavigate } from "@solidjs/router";
import {
  ArchiveRestore,
  Ellipsis,
  FolderKanban,
  Lightbulb,
  Settings,
  Sparkles,
  Sunrise,
} from "lucide";
import { createEffect, createSignal, Loading, onCleanup, Show } from "solid-js";

import { documentScroller, scrollWithWindow } from "../../lib/document-scroll";
import { count } from "../../lib/format";
import { desktop } from "../../lib/viewport";
import { queryClient, ready } from "../../queries/client";
import { recordVisit, useMorning } from "../../queries/dream";
import { useSuggestionCount } from "../../queries/dream-projects";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { CountBadge } from "../../ui/count-badge";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Page } from "../../ui/page";
import { PullIndicator, usePullToRefresh } from "../../ui/pull-to-refresh";
import { Toolbar } from "../../ui/toolbar";
import { DeckUndo } from "../gallery/deck-undo";
import { page, resets, scrollers } from "../shell/pages";
import { DreamStatus, useStatusActions } from "./allocation";
import { AvoidSuggestion } from "./avoid-suggestion";
import { DeckFilters, DeckSort, KindMenu, undoLast } from "./deck-head";
import { prefs, randomSeed, savePrefs } from "./deck-prefs";
import { DreamDeck } from "./dream-deck";
import { morningCards, MorningPicks, openMorning } from "./morning-picks";
import { activeFilters, lastJudged, NO_FILTERS } from "./state";

function DreamMenu() {
  const navigate = useNavigate();
  const me = useMe();
  const status = useStatusActions();
  const suggestions = useSuggestionCount();
  const morning = useMorning();
  return (
    <>
      <Menu
        label="Dream"
        header={<DreamStatus />}
        trigger={(p) => (
          <Button
            {...p}
            variant="ghost"
            label="More"
            title={suggestions() ? `More · ${count(suggestions(), "Suggestion")}` : undefined}
          >
            <Icon of={Ellipsis} />
            <Show when={suggestions()}>{(n) => <CountBadge count={n()} />}</Show>
          </Button>
        )}
        items={() => {
          const actions = status.rows();
          return [
            ...actions,
            {
              label: "Discards",
              description: "What Dream didn't keep.",
              icon: <Icon of={ArchiveRestore} />,
              divider: actions.length > 0,
              onSelect: () => navigate("/dream-settings/discards"),
            },
            ...(morningCards(ready(morning)).length
              ? [
                  {
                    label: "Morning Picks",
                    description: "The best new results.",
                    icon: <Icon of={Sunrise} />,
                    onSelect: openMorning,
                  },
                ]
              : []),
            {
              label: "Projects",
              description: "What Dream works towards.",
              icon: <Icon of={FolderKanban} />,
              onSelect: () => navigate("/dream-settings/projects"),
            },
            {
              label: "Suggestions",
              description: "Changes to accept or decline.",
              hint: suggestions() ? String(suggestions()) : undefined,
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
            {
              label: "Settings",
              description: "What Dream makes and how much.",
              icon: <Icon of={Settings} />,
              divider: true,
              onSelect: () => navigate("/settings/dream"),
            },
          ];
        }}
      />
      {status.confirm()}
    </>
  );
}

/** Dream: the deck to judge (`/dream`, and any address under it). */
export default function Dream() {
  const [scroller, setScroller] = createSignal<HTMLDivElement>();
  const pull = usePullToRefresh(
    () => (desktop() ? scroller() : documentScroller()),
    () => queryClient.invalidateQueries({ queryKey: ["plugin", "dream"] }),
  );
  // Dream may mount ahead while hidden, so a visit is each time it shows.
  createEffect(
    () => page() === "dream",
    (shown) => void (shown && recordVisit()),
  );
  resets.set("dream", () => {
    if (!activeFilters(prefs) && prefs.sort === "mixed") return false;
    savePrefs({
      ...NO_FILTERS,
      sort: "mixed",
      seed: randomSeed(),
    });
    return true;
  });
  onCleanup(() => resets.delete("dream"));
  // On a phone the page scrolls with the window while it shows, as lib/document-scroll.ts sets out.
  createEffect(
    () => !desktop() && page() === "dream",
    (own) => {
      const el = own ? documentScroller() : scroller();
      if (el) scrollers.set("dream", el);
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
          after={<DeckUndo run={lastJudged() && undoLast} />}
          sort={<DeckSort />}
          tools={
            <Loading>
              <DreamMenu />
            </Loading>
          }
        />
      </Page>
      <PullIndicator
        distance={pull.distance()}
        ready={pull.ready()}
        refreshing={pull.refreshing()}
      />
      <Loading>
        <MorningPicks fallback={<AvoidSuggestion />} />
      </Loading>
      <div ref={setScroller} class="flex min-h-0 flex-1 flex-col">
        <Loading fallback={<LoadingState label="Loading Dream" />}>
          <DreamDeck />
        </Loading>
      </div>
    </div>
  );
}
