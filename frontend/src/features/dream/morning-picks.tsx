import { useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { CircleMinus, CirclePlus, Undo2 } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { DreamCard, DreamLesson, DreamMorning } from "../../api/types.gen";
import { count, duration, long } from "../../lib/format";
import { persisted } from "../../lib/persisted";
import { ready } from "../../queries/client";
import { mediaOf, sendMore, sendVerdict, useMorning, type DreamKind } from "../../queries/dream";
import { useLoraTitles } from "../../queries/library";
import { useModelName } from "../../queries/models";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { Group } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Page } from "../../ui/page";
import { Row } from "../../ui/row";
import { Sheet } from "../../ui/sheet";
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
export function MorningPicks(props: {
  /** Shown while the bar isn't, so only one line stands over the deck. */
  fallback: JSX.Element;
}) {
  const morning = useMorning();
  const picks = createMemo(() => morningCards(ready(morning)));
  const shown = () => picks().length > 0 && seen.dismissed !== ready(morning)?.builtAt;
  return (
    <>
      <Show when={shown()} fallback={props.fallback}>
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

const KIND: Record<string, string> = { lora: "LoRA", model: "Model", tag: "Tag" };
const taught = (l: DreamLesson) =>
  l.strength
    ? `Best at ${l.strength}`
    : l.decided
      ? `Liked ${l.liked} of ${l.decided}`
      : "Preferred";

function MorningSheet(props: { morning: DreamMorning; picks: DreamCard[] }) {
  const navigate = useNavigate();
  const modelName = useModelName();
  const loraTitle = useLoraTitles();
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
  const lessons = () =>
    (props.morning.learnt ?? [])
      .map((l) => ({ ...l, label: l.kind === "lora" ? loraTitle(l.name) : l.modelName || l.name }))
      .filter((l) => l.label);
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
                              label="More of This"
                              icon={CirclePlus}
                              onClick={() => judge(c(), sendMore(c(), m().id))}
                            />
                            <TileButton
                              label="Less of This"
                              icon={CircleMinus}
                              onClick={() =>
                                judge(
                                  c(),
                                  sendVerdict(c(), { action: "dislike", reason: "similar" }),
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
        <Show when={lessons().length}>
          <Group
            title="What Dream Learnt"
            action={
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setOpen(false);
                  navigate("/dream-settings/taste");
                }}
              >
                Open Taste
              </Button>
            }
          >
            <For each={lessons()}>
              {(l) => (
                <Row label={l.label} hint={KIND[l.kind]}>
                  <span class="text-sm text-muted tabular-nums">{taught(l)}</span>
                </Row>
              )}
            </For>
          </Group>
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
