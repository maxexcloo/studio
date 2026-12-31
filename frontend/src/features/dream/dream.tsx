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

import { page, resets, scrollers } from "../../app/pages/pages";
import { dreamKeys } from "../../data/plugin-cache/dream";
import { desktop } from "../../lib/screen/viewport";
import { documentScroller, scrollWithWindow } from "../../lib/scroll/document-scroll";
import { count } from "../../lib/values/format";
import { hasPlugin, useMe } from "../../queries/account/settings";
import { queryClient, ready } from "../../queries/client/client";
import { useSuggestionCounts } from "../../queries/plugins/suggestions";
import { Toolbar } from "../../ui/bars/toolbar";
import { Button, CountBadge } from "../../ui/buttons/button";
import { LoadingState } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { Menu } from "../../ui/menus/menu";
import { Page } from "../../ui/pages/page";
import { PullIndicator, usePullToRefresh } from "../../ui/pages/pull-to-refresh";
import { DeckUndo } from "../gallery/review/deck-undo";
import { DreamStatus, useStatusActions } from "./allocation";
import { DeckFilters, DeckSort, KindMenu, undoLast } from "./cards/deck-head";
import { prefs, randomSeed, savePrefs } from "./cards/deck-prefs";
import { DreamDeck } from "./cards/dream-deck";
import { morningCards, MorningPicks, morningShown, openMorning } from "./cards/morning-picks";
import { activeFilters, lastJudged, NO_FILTERS } from "./cards/state";
import { recordVisit, useMorning } from "./queries/deck";

function DreamMenu() {
  const navigate = useNavigate();
  const me = useMe();
  const status = useStatusActions();
  const waiting = useSuggestionCounts();
  const suggestions = () => waiting().all;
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
          const actions = status.resets();
          const hasMorning = morningCards(ready(morning)).length > 0;
          return [
            ...actions,
            ...(hasMorning
              ? [
                  {
                    label: "Morning Picks",
                    description: "The best new results.",
                    icon: <Icon of={Sunrise} />,
                    divider: actions.length > 0,
                    onSelect: openMorning,
                  },
                ]
              : []),
            {
              label: "Discards",
              icon: <Icon of={ArchiveRestore} />,
              divider: actions.length > 0 || hasMorning,
              onSelect: () => navigate("/dream-settings/discards"),
            },
            {
              label: "Projects",
              icon: <Icon of={FolderKanban} />,
              onSelect: () => navigate("/dream-settings/projects"),
            },
            {
              label: "Suggestions",
              description: "What Dream and Studio propose.",
              hint: suggestions() ? String(suggestions()) : undefined,
              icon: <Icon of={Lightbulb} />,
              onSelect: () => navigate("/dream-settings/suggestions"),
            },
            ...(hasPlugin(me, "taste")
              ? [
                  {
                    label: "Taste",
                    icon: <Icon of={Sparkles} />,
                    onSelect: () => navigate("/dream-settings/taste"),
                  },
                ]
              : []),
            {
              label: "Settings",
              description: "Limits, mix and upscaling.",
              icon: <Icon of={Settings} />,
              divider: true,
              onSelect: () => navigate("/dream-settings/settings"),
            },
            ...status.withdrawal(),
          ];
        }}
      />
      {status.confirm()}
    </>
  );
}

/** Dream: the deck to judge (`/dream`, and any address under it). */
export default function Dream() {
  const morning = useMorning();
  const [scroller, setScroller] = createSignal<HTMLDivElement>();
  const pull = usePullToRefresh(
    () => (desktop() ? scroller() : documentScroller()),
    () => queryClient.invalidateQueries({ queryKey: dreamKeys.all }),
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
  // On a phone the page scrolls with the window while it shows, as lib/scroll/document-scroll.ts sets out.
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
    <div class="flex h-full flex-col overflow-y-clip">
      <Page class="page-bar shrink-0">
        <Toolbar
          placed
          noun="Dream"
          start={
            <KindMenu
              picks={morningCards(ready(morning))}
              announced={morningShown(ready(morning))}
            />
          }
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
        <MorningPicks />
      </Loading>
      <div ref={setScroller} class="flex min-h-0 flex-1 flex-col">
        <Loading fallback={<LoadingState label="Loading Dream" />}>
          <DreamDeck />
        </Loading>
      </div>
    </div>
  );
}
