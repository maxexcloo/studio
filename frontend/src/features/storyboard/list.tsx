import { useNavigate } from "@solidjs/router";
import { Plus } from "lucide";
import { createMemo, For, Show } from "solid-js";

import { coverUrl } from "../../api/media";
import { drafting, setDrafting } from "../../app/openers/storyboard-draft";
import { kept } from "../../lib/history/entry";
import { matches } from "../../lib/lists/search";
import { ago } from "../../lib/values/format";
import { Toolbar } from "../../ui/bars/toolbar";
import { Button } from "../../ui/buttons/button";
import { EachOpening } from "../../ui/layers/opening";
import { Empty } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { Page } from "../../ui/pages/page";
import { Group, RecordRow } from "../../ui/rows/group";
import { StoryboardForm } from "./form";
import { Header, lengthOf } from "./header";
import { nameOf, useDeleteItem } from "./menu";
import { useStoryboards } from "./queries";

/** Every storyboard, the latest changed first. */
export function Storyboards(props: { back: () => void }) {
  const navigate = useNavigate();
  const storyboards = useStoryboards();
  const deleteItem = useDeleteItem();
  const [q, setQ] = kept("storyboards:q", "");
  const all = () => storyboards.data ?? [];
  const shown = createMemo(() => all().filter((b) => matches(`${b.title} ${b.brief}`, q())));
  return (
    <>
      <Header title="Storyboards" back={props.back} />
      <div class="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
        <Page width="reading" class="flex flex-1 flex-col gap-3 pb-8">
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
        </Page>
      </div>
      <EachOpening of={drafting()} onClose={() => setDrafting(undefined)}>
        {(from, opening) => (
          <StoryboardForm
            {...opening}
            from={from}
            onSaved={(b) => navigate(`/storyboard/${b.id}`)}
          />
        )}
      </EachOpening>
    </>
  );
}
