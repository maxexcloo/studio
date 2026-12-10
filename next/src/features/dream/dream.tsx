import { useLocation, useNavigate } from "@solidjs/router";
import { Ellipsis, Settings2, Sparkles } from "lucide";
import { Loading, Match, onSettled, Switch } from "solid-js";

import { recordVisit } from "../../queries/dream";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { TabList } from "../../ui/tabs";
import { scrollers } from "../shell/pages";
import { Deck } from "./deck";
import { Past } from "./past";
import { Projects } from "./projects";
import { DreamSettings } from "./settings-sheet";
import { DREAM_VIEWS, setSettingsOpen, setSince, type DreamView } from "./state";
import { Suggestions } from "./suggestions";

/** Dream: the deck to judge, and the projects, suggestions and past results behind it (`/dream/:view`). */
export default function Dream() {
  const location = useLocation();
  const navigate = useNavigate();
  const view = (): DreamView =>
    DREAM_VIEWS.find((v) => v.value === location.pathname.split("/")[2])?.value ?? "deck";
  const show = (v: DreamView) => navigate(v === "deck" ? "/dream" : `/dream/${v}`);
  let scroller!: HTMLDivElement;
  onSettled(() => {
    scrollers.set("dream", scroller);
    void recordVisit().then((r) => setSince(r.since));
  });
  return (
    <div class="flex h-full flex-col">
      <div class="mx-auto flex h-12 w-full max-w-5xl shrink-0 items-center gap-1 px-2 md:px-6">
        <TabList
          label="Dream Views"
          value={view()}
          onChange={show}
          options={[...DREAM_VIEWS]}
          class="min-w-0 flex-1 md:flex-none max-md:[&_[role=tab]]:px-2.5!"
        />
        <span class="hidden flex-1 md:block" />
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
              label: "Taste",
              icon: <Icon of={Sparkles} />,
              onSelect: () => navigate("/settings/taste"),
            },
          ]}
        />
      </div>
      <div
        ref={scroller}
        class={[
          "min-h-0 flex-1",
          view() === "deck" ? "flex flex-col" : "overflow-y-auto overscroll-y-contain",
        ]}
      >
        <Loading fallback={<LoadingState label="Loading Dream" />}>
          <Switch>
            <Match when={view() === "deck"}>
              <Deck />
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
    </div>
  );
}
