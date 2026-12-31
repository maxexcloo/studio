import { useNavigate } from "@solidjs/router";
import { Plus } from "lucide";
import { createEffect, createMemo, createSignal, For, Loading, Show } from "solid-js";

import { coverUrl } from "../../api/media";
import { drafting, setDrafting } from "../../app/openers/storyboard-draft";
import { Guard } from "../../app/pages/guard";
import { page, scrollers } from "../../app/pages/pages";
import { kept } from "../../lib/history/entry";
import { matches } from "../../lib/lists/search";
import { desktop } from "../../lib/screen/viewport";
import { documentScroller, scrollWithWindow } from "../../lib/scroll/document-scroll";
import { ago } from "../../lib/values/format";
import { queryClient } from "../../queries/client/client";
import { Toolbar } from "../../ui/bars/toolbar";
import { Button } from "../../ui/buttons/button";
import { EachOpening } from "../../ui/layers/opening";
import { Empty, LoadingState } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { Page } from "../../ui/pages/page";
import { PullIndicator, usePullToRefresh } from "../../ui/pages/pull-to-refresh";
import { Group, RecordRow } from "../../ui/rows/group";
import { storyboardKeys } from "./cache";
import { StoryboardForm } from "./form";
import { lengthOf } from "./header";
import { nameOf, useDeleteItem } from "./menu";
import { useStoryboards } from "./queries";

/** Storyboards: every one, the latest changed first. One opens over the page. */
export default function Storyboards() {
  const navigate = useNavigate();
  const [pane, setPane] = createSignal<HTMLDivElement>();
  const [q, setQ] = kept("storyboards:q", "");
  const pull = usePullToRefresh(
    () => (desktop() ? pane() : documentScroller()),
    () => queryClient.invalidateQueries({ queryKey: storyboardKeys.all }),
  );
  // On a phone the page scrolls with the window while it shows, as lib/scroll/document-scroll.ts sets out.
  createEffect(
    () => [!desktop() && page() === "storyboard", pane()] as const,
    ([own, el]) => {
      if (own || el) scrollers.set("storyboard", own ? documentScroller() : el!);
      return own ? scrollWithWindow("page", "storyboard") : undefined;
    },
  );
  return (
    <div ref={setPane} class="pane h-full">
      <Page width="reading" class="flex min-h-full flex-col gap-3 pb-8">
        <div class="page-bar sticky top-(--shell-top) z-(--layer-raised) -mx-(--page-inset) bg-background px-(--page-inset)">
          <Toolbar
            placed
            noun="Storyboards"
            q={q()}
            onQ={setQ}
            primary={
              <Button variant="secondary" onClick={() => setDrafting({})}>
                <Icon of={Plus} />
                New Storyboard
              </Button>
            }
          />
        </div>
        <PullIndicator
          distance={pull.distance()}
          ready={pull.ready()}
          refreshing={pull.refreshing()}
        />
        <Guard what="your storyboards">
          <Loading fallback={<LoadingState label="Loading Storyboards" />}>
            <Rows q={q()} />
          </Loading>
        </Guard>
      </Page>
      <EachOpening of={drafting()} onClose={() => setDrafting(undefined)}>
        {(from, opening) => (
          <StoryboardForm
            {...opening}
            from={from}
            onSaved={(b) => navigate(`/storyboard/${b.id}`)}
          />
        )}
      </EachOpening>
    </div>
  );
}

function Rows(props: { q: string }) {
  const navigate = useNavigate();
  const storyboards = useStoryboards();
  const deleteItem = useDeleteItem();
  const all = () => storyboards.data ?? [];
  const shown = createMemo(() => all().filter((b) => matches(`${b.title} ${b.brief}`, props.q)));
  return (
    <Show
      when={shown().length}
      fallback={<Empty>{all().length ? "No Matches" : "No Storyboards"}</Empty>}
    >
      <Group>
        <For each={shown()} keyed={(b) => b.id}>
          {(b) => (
            <RecordRow
              name={nameOf(b())}
              cover={coverUrl(b().cover)}
              meta={`${lengthOf(b().shots, b().length)} · ${ago(b().updatedAt)}`}
              onOpen={() => navigate(`/storyboard/${b().id}`)}
              menu={() => [deleteItem(b())]}
            />
          )}
        </For>
      </Group>
    </Show>
  );
}
