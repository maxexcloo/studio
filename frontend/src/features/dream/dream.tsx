import { useLocation, useNavigate } from "@solidjs/router";
import { Ellipsis, Gauge, Settings2, Sparkles } from "lucide";
import { Loading, Match, onSettled, Show, Switch } from "solid-js";

import { desktop } from "../../lib/viewport";
import { recordVisit, useDreamCount } from "../../queries/dream";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Page } from "../../ui/page";
import { Select } from "../../ui/select";
import { TabList } from "../../ui/tabs";
import { holdSwipes, scrollers } from "../shell/pages";
import { DreamStatus } from "./allocation";
import { Comparisons } from "./comparisons";
import { KindSwitch, PauseToggle } from "./deck-head";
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

type ViewOption = { value: DreamView; label: string; count?: number };

/** Tabs on desktop, a select on phones; a view's count follows its name. */
function ViewPicker(props: {
  view: DreamView;
  show: (v: DreamView) => void;
  options: ViewOption[];
}) {
  return (
    <Show
      when={desktop()}
      fallback={
        <Select
          label="Dream Views"
          class="w-22 shrink-0"
          value={props.view}
          onChange={(v) => props.show(v as DreamView)}
          options={props.options.map((o) => ({
            value: o.value,
            label: o.count ? `${o.label} (${o.count})` : o.label,
          }))}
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
    DREAM_VIEWS.find((v) => v.value === location.pathname.split("/")[2])?.value ?? "deck";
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
      <Page class="flex h-12 max-w-5xl shrink-0 items-center gap-1">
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
            <PauseToggle />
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
