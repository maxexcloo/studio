import { useLocation, useNavigate } from "@solidjs/router";
import { ChevronDown, Ellipsis, Gauge, Pause, Play, Settings2, Sparkles } from "lucide";
import { Loading, Match, onSettled, Show, Switch } from "solid-js";

import { desktop } from "../../lib/viewport";
import { recordVisit, useDreamCount, useDreamState, usePause } from "../../queries/dream";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Page } from "../../ui/page";
import { TabList } from "../../ui/tabs";
import { holdSwipes, scrollers } from "../shell/pages";
import { pagePath } from "../viewer/link";
import { DreamStatus } from "./allocation";
import { Comparisons } from "./comparisons";
import { KindSwitch, PauseToggle, PICKER } from "./deck-head";
import { DreamDeck } from "./dream-deck";
import { Past } from "./past";
import { Projects } from "./projects";
import { DreamSettings } from "./settings-sheet";
import { DREAM_VIEWS, setSettingsOpen, setStatusOpen, type DreamView } from "./state";
import { Suggestions } from "./suggestions";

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

/** Pause or Resume as an icon named for its action, so the phone toolbar keeps one row. */
function PhonePause() {
  const state = useDreamState();
  const pause = usePause();
  return (
    <Show when={!state.data.locked?.includes("paused")}>
      <Button
        variant="ghost"
        label={state.data.paused ? "Resume Dream" : "Pause Dream"}
        onClick={() => pause.mutate(!state.data.paused)}
      >
        <Icon of={state.data.paused ? Play : Pause} />
      </Button>
    </Show>
  );
}

type ViewOption = { value: DreamView; label: string; count?: number };

/** Tabs on desktop; on phones the page's heading is its picker. A view's count follows its name. */
function ViewPicker(props: {
  view: DreamView;
  show: (v: DreamView) => void;
  options: ViewOption[];
}) {
  const current = () => props.options.find((o) => o.value === props.view) ?? props.options[0];
  return (
    <Show
      when={desktop()}
      fallback={
        <Menu
          label="Dream Views"
          placement="bottom-start"
          items={props.options.map((o) => ({
            label: o.label,
            hint: o.count?.toString(),
            checked: o.value === props.view,
            onSelect: () => props.show(o.value),
          }))}
          trigger={(p) => (
            // The page's heading, as Library's is on phones, rather than a second pill beside Kind.
            // oxlint-disable-next-line studio/no-raw-control
            <button
              {...p}
              class={`flex min-h-11 items-center gap-1.5 rounded-md focus-visible:status-focused ${PICKER}`}
            >
              {current().label}
              <Icon of={ChevronDown} class="text-muted" />
            </button>
          )}
        />
      }
    >
      <TabList
        label="Dream Views"
        value={props.view}
        onChange={props.show}
        options={props.options}
      />
    </Show>
  );
}

/** Dream: the deck to judge, and the projects, suggestions and past results behind it (`/dream/:view`). */
export default function Dream() {
  const location = useLocation();
  const navigate = useNavigate();
  const view = (): DreamView =>
    DREAM_VIEWS.find((v) => v.value === pagePath(location).split("/")[2])?.value ?? "deck";
  const show = (v: DreamView) => navigate(v === "deck" ? "/dream" : `/dream/${v}`);
  const count = useDreamCount();
  // Comparisons show how many wait, so they aren't missed from the deck.
  const waiting = () => (count.data?.image.comparisons ?? 0) + (count.data?.video.comparisons ?? 0);
  const views = (): ViewOption[] =>
    DREAM_VIEWS.map((v) =>
      v.value === "comparisons" && waiting() ? { ...v, count: waiting() } : v,
    );
  let scroller!: HTMLDivElement;
  // Cards swipe sideways here, so the pager does not.
  holdSwipes("dream");
  onSettled(() => {
    scrollers.set("dream", scroller);
    void recordVisit();
  });
  return (
    <div class="flex h-full flex-col">
      <Page class="flex h-12 shrink-0 items-center gap-2">
        <Loading fallback={<ViewPicker view={view()} show={show} options={[...DREAM_VIEWS]} />}>
          <ViewPicker view={view()} show={show} options={views()} />
        </Loading>
        <Show when={view() === "deck"}>
          <Loading>
            <KindSwitch ready />
          </Loading>
        </Show>
        <span class="flex-1" />
        <Show when={view() === "deck"}>
          <Loading>
            <Show when={desktop()} fallback={<PhonePause />}>
              <PauseToggle />
            </Show>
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
          view() !== "deck" && view() !== "comparisons" && "overflow-y-auto overscroll-y-contain",
        ]}
      >
        <Loading fallback={<LoadingState label="Loading Dream" />}>
          <Switch>
            <Match when={view() === "deck"}>
              <DreamDeck />
            </Match>
            <Match when={view() === "comparisons"}>
              <Comparisons />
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
