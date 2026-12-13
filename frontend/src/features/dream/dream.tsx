import { useLocation, useNavigate } from "@solidjs/router";
import { Ellipsis, Gauge, RotateCcw, Settings2, Sparkles } from "lucide";
import { Loading, Match, onSettled, Show, Switch } from "solid-js";

import { desktop } from "../../lib/viewport";
import { recordVisit } from "../../queries/dream";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Page } from "../../ui/page";
import { Select } from "../../ui/select";
import { TabList } from "../../ui/tabs";
import { holdSwipes, scrollers } from "../shell/pages";
import { DreamStatus } from "./allocation";
import { DeckControls, useFailed } from "./deck-head";
import { DreamDeck } from "./dream-deck";
import { Past } from "./past";
import { Projects } from "./projects";
import { DreamSettings } from "./settings-sheet";
import { DREAM_VIEWS, setSettingsOpen, setStatusOpen, type DreamView } from "./state";
import { Suggestions } from "./suggestions";

/** The Dream menu; on phones it also retries failed cards, which the header has no room for. */
function DreamMenu() {
  const navigate = useNavigate();
  const failed = useFailed();
  return (
    <Menu
      trigger={(p) => (
        <Button {...p} variant="ghost" label="Dream Menu">
          <Icon of={Ellipsis} />
        </Button>
      )}
      items={[
        ...(!desktop() && failed.count()
          ? [
              {
                label: `Retry ${failed.count()} Failed`,
                icon: <Icon of={RotateCcw} />,
                onSelect: failed.retry,
              },
            ]
          : []),
        {
          label: "Dream Settings…",
          icon: <Icon of={Settings2} />,
          onSelect: () => setSettingsOpen(true),
        },
        {
          label: "Dream Status…",
          icon: <Icon of={Gauge} />,
          onSelect: () => setStatusOpen(true),
        },
        {
          label: "Taste",
          icon: <Icon of={Sparkles} />,
          onSelect: () => navigate("/settings/taste"),
        },
      ]}
    />
  );
}

/** Dream: the deck to judge, and the projects, suggestions and past results behind it (`/dream/:view`). */
export default function Dream() {
  const location = useLocation();
  const navigate = useNavigate();
  const view = (): DreamView =>
    DREAM_VIEWS.find((v) => v.value === location.pathname.split("/")[2])?.value ?? "deck";
  const show = (v: DreamView) => navigate(v === "deck" ? "/dream" : `/dream/${v}`);
  let scroller!: HTMLDivElement;
  // Cards swipe sideways here, so the pager does not.
  holdSwipes("dream");
  onSettled(() => {
    scrollers.set("dream", scroller);
    void recordVisit();
  });
  return (
    <div class="flex h-full flex-col">
      <Page class="flex h-12 max-w-5xl shrink-0 items-center gap-1">
        <Show
          when={desktop()}
          fallback={
            <Select
              label="Dream Views"
              class="w-26 shrink-0"
              value={view()}
              onChange={(v) => show(v as DreamView)}
              options={[...DREAM_VIEWS]}
            />
          }
        >
          <TabList label="Dream Views" value={view()} onChange={show} options={[...DREAM_VIEWS]} />
        </Show>
        <span class="flex-1" />
        <Show when={view() === "deck"}>
          <Loading>
            <DeckControls />
          </Loading>
        </Show>
        <Loading>
          <DreamMenu />
        </Loading>
      </Page>
      <div
        ref={scroller}
        class={[
          "min-h-0 flex-1",
          "flex flex-col",
          view() !== "deck" && "overflow-y-auto overscroll-y-contain",
        ]}
      >
        <Loading fallback={<LoadingState label="Loading Dream" />}>
          <Switch>
            <Match when={view() === "deck"}>
              <DreamDeck />
            </Match>
            <Match when={view() === "projects"}>
              <Projects />
            </Match>
            <Match when={view() === "suggestions"}>
              <Suggestions />
            </Match>
            <Match when={view() === "past"}>
              <Past />
            </Match>
          </Switch>
        </Loading>
      </div>
      <DreamSettings />
      <DreamStatus />
    </div>
  );
}
