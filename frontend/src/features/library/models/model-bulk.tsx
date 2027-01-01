import { Show } from "solid-js";

import type { JSONValue, LibraryEntry } from "../../../api/types.gen";
import { dataOf } from "../../../app/library/library-data";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { useRadianceAction } from "../../../queries/library/library";
import { MarkReviewed } from "../list/review";
import { BulkButton } from "../list/selection";
import { useSaveItem } from "../record/queries";
import { turnedOn, useTurnModels } from "./model-list";
import { type Card, type ModelBenchmarks } from "./model-view";

/** What a model selection can do at once, A–Z. */
export function ModelBulk(props: {
  cards: Card[];
  savedOf: (id: string) => LibraryEntry | undefined;
  /** A model's record to change, made where it has none. */
  recordOf: (m: Card) => LibraryEntry;
  uncensoredOf: (id: string) => boolean;
  namedUncensored: (id: string) => boolean;
  benchmark: ReturnType<ModelBenchmarks["several"]>;
}) {
  const me = useMe();
  const act = useRadianceAction();
  const save = useSaveItem();
  const each = (action: "park" | "pin" | "unpin", cards: Card[]) => {
    for (const m of cards) void act.mutate({ name: m.id, action }).catch(() => {});
  };
  // A model whose name says it is uncensored has no mark to change.
  const markable = () => props.cards.filter((m) => !props.namedUncensored(m.id));
  const uncensored = () => markable().every((m) => props.uncensoredOf(m.id));
  const turn = useTurnModels();
  const records = () => props.cards.map(props.recordOf);
  // The cards here are Radiance's, which join Dream unless their records say otherwise.
  const dreamable = () =>
    records().filter((e) => ["image", "video"].includes(dataOf(e).kind ?? ""));
  const inDream = (e: LibraryEntry) => dataOf(e).dream !== false;
  const flag = (on: boolean) => {
    for (const m of markable())
      void save.mutate({ ...props.recordOf(m), uncensored: on }).catch(() => {});
  };
  const resident = () => props.cards.filter((m) => m.state === "resident");
  return (
    <>
      <MarkReviewed records={props.cards.map((m) => props.savedOf(m.id))} />
      <Show when={props.benchmark}>
        {(b) => (
          <BulkButton
            disabled={b().busy}
            title={b().busy ? "Benchmarks are waiting or running." : undefined}
            onClick={() => b().run()}
          >
            Benchmark
          </BulkButton>
        )}
      </Show>
      <Show when={records().some(turnedOn)}>
        <BulkButton onClick={() => turn(records(), false)}>Disable</BulkButton>
      </Show>
      <Show when={!records().every(turnedOn)}>
        <BulkButton onClick={() => turn(records(), true)}>Enable</BulkButton>
      </Show>
      <Show when={resident().length}>
        <BulkButton onClick={() => each("park", resident())}>Park</BulkButton>
      </Show>
      <Show when={props.cards.some((m) => !m.pinned)}>
        <BulkButton
          onClick={() =>
            each(
              "pin",
              props.cards.filter((m) => !m.pinned),
            )
          }
        >
          Pin
        </BulkButton>
      </Show>
      <Show when={props.cards.some((m) => m.pinned)}>
        <BulkButton
          onClick={() =>
            each(
              "unpin",
              props.cards.filter((m) => m.pinned),
            )
          }
        >
          Unpin
        </BulkButton>
      </Show>
      <Show when={hasPlugin(me, "dream") && dreamable().length}>
        <BulkButton
          pressed={dreamable().every(inDream)}
          onClick={() => {
            const on = !dreamable().every(inDream);
            for (const e of dreamable())
              if (inDream(e) !== on)
                void save
                  .mutate({ ...e, data: { ...(e.data as object), dream: on } as JSONValue })
                  .catch(() => {});
          }}
        >
          Use in Dream
        </BulkButton>
      </Show>
      <Show when={markable().length}>
        <BulkButton
          pressed={uncensored()}
          onClick={() => {
            flag(!uncensored());
          }}
        >
          Uncensored
        </BulkButton>
      </Show>
    </>
  );
}
