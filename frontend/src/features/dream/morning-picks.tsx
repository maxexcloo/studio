import { CircleMinus, CirclePlus, Undo2 } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { DreamCard, DreamMorning } from "../../api/types.gen";
import { count, duration, long } from "../../lib/format";
import { persisted } from "../../lib/persisted";
import { ready } from "../../queries/client";
import { mediaOf, sendMore, sendVerdict, useMorning, type DreamKind } from "../../queries/dream";
import { useModelName } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { Group } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Page } from "../../ui/page";
import { Row } from "../../ui/row";
import { Sheet } from "../../ui/sheet";
import { TextLink } from "../../ui/text-link";
import { PILL, TileButton, TileFoot, TileHead } from "../../ui/tile-corners";
import { modelOf, titleOfCard } from "./card";
import { takeCard, undoLast } from "./deck-head";
import { savePrefs } from "./deck-prefs";
import { bringBack, isOff, lastJudgedOf, NO_FILTERS, pushJudged } from "./state";

/** The summary whose bar was dismissed, by when it was built. */
const [seen, saveSeen] = persisted("dream:morning", { dismissed: 0 });
const [open, setOpen] = createSignal(false);
export const openMorning = () => void setOpen(true);

/** The picks still to judge. */
export const morningCards = (m?: DreamMorning) => (m?.cards ?? []).filter((c) => !isOff(c.id));

/** One line over the deck while Morning Picks has some to judge, until dismissed, and the sheet it opens. */
export function MorningPicks() {
  const morning = useMorning();
  const picks = createMemo(() => morningCards(ready(morning)));
  const shown = () => picks().length > 0 && seen.dismissed !== ready(morning)?.builtAt;
  return (
    <>
      <Show when={shown()}>
        <Page class="flex shrink-0 items-center gap-2 pb-2 text-sm">
          <span class="min-w-0 flex-1 truncate">
            Morning Picks <span class="text-muted tabular-nums">{picks().length}</span>
          </span>
          <Button
            size="sm"
            variant="tertiary"
            class="shrink-0"
            title="Hides this until the next Morning Picks."
            onClick={() => saveSeen({ dismissed: ready(morning)?.builtAt ?? 0 })}
          >
            Dismiss
          </Button>
          <Button size="sm" variant="secondary" class="shrink-0" onClick={openMorning}>
            Open
          </Button>
        </Page>
      </Show>
      <Show when={ready(morning)?.builtAt}>
        <MorningSheet morning={ready(morning)!} picks={picks()} />
      </Show>
    </>
  );
}

function MorningSheet(props: { morning: DreamMorning; picks: DreamCard[] }) {
  const me = useMe();
  const modelName = useModelName();
  // The picks judged here, which Undo takes back whichever kind the deck shows.
  const [judged, setJudged] = createSignal<number[]>([]);
  const last = () => lastJudgedOf(judged());
  const judge = (card: DreamCard, sending: Promise<unknown>) => {
    pushJudged({ card, liked: false });
    setJudged((ids) => [...ids, card.id]);
    void takeCard(card, sending);
  };
  /** Deals the pick on top of the deck, with the rest of its kind behind it. */
  const deal = (card: DreamCard) => {
    const rest = props.picks.filter((c) => c.kind === card.kind && c.id !== card.id);
    for (const c of [card, ...rest].reverse()) bringBack(c);
    savePrefs({ ...NO_FILTERS, kind: card.kind as DreamKind });
    setOpen(false);
  };
  const unliked = () => (props.morning.unliked ?? []).filter((m) => m.modelName);
  return (
    <Sheet
      open={open()}
      onOpenChange={setOpen}
      title="Morning Picks"
      placement="right"
      reopens
      wide
      actions={
        <Show when={last()}>
          {(j) => (
            <Button variant="ghost" size="sm" label="Undo" onClick={() => undoLast(j())}>
              <Icon of={Undo2} />
            </Button>
          )}
        </Show>
      }
    >
      <div class="space-y-5">
        <Show when={props.picks.length} fallback={<Empty compact>No More Picks</Empty>}>
          <div class="grid grid-cols-2 gap-2 md:grid-cols-5">
            <For each={props.picks} keyed={(c) => c.id}>
              {(c) => (
                <Show when={mediaOf(c())[0]}>
                  {(m) => (
                    <div class="relative aspect-square overflow-hidden rounded-tile bg-default">
                      <button
                        type="button"
                        aria-label={`Show ${titleOfCard(c(), m())} in Dream`}
                        class="block size-full cursor-pointer outline-none focus-visible:status-focused"
                        onClick={() => deal(c())}
                      >
                        <img
                          src={thumbUrl(m())}
                          alt=""
                          draggable="false"
                          class="size-full object-cover"
                        />
                      </button>
                      <TileHead
                        shown="always"
                        actions="never"
                        badges={
                          <Show when={m().duration}>
                            {(s) => <span class={PILL}>{duration(s())}</span>}
                          </Show>
                        }
                      />
                      <TileFoot
                        caption="always"
                        title={titleOfCard(c(), m())}
                        detail={modelOf(c(), modelName, m().id)}
                        buttons={
                          <span class="flex gap-1">
                            <TileButton
                              label="Steer Dream Toward This"
                              icon={CirclePlus}
                              onClick={() => judge(c(), sendMore(c(), m().id))}
                            />
                            <TileButton
                              label="Steer Dream Away From This"
                              icon={CircleMinus}
                              onClick={() =>
                                judge(
                                  c(),
                                  sendVerdict(c(), {
                                    action: "dislike",
                                    reason: "similar",
                                  }),
                                )
                              }
                            />
                          </span>
                        }
                      />
                    </div>
                  )}
                </Show>
              )}
            </For>
          </div>
        </Show>
        <Show when={props.morning.learnt?.length && hasPlugin(me, "taste")}>
          <p class="text-sm">
            <TextLink href="/dream-settings/taste" onClick={() => setOpen(false)}>
              What Dream Learnt
            </TextLink>
          </p>
        </Show>
        <Show when={unliked().length}>
          <Group title="Models Without Likes">
            <For each={unliked()}>
              {(m) => (
                <Row label={m.modelName}>
                  <span class="text-sm text-muted tabular-nums">
                    {`${count(m.results, "Result")} · ${long(m.tookMs)}`}
                  </span>
                </Row>
              )}
            </For>
          </Group>
        </Show>
      </div>
    </Sheet>
  );
}
