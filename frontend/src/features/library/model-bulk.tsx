import { Show } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { useRadianceAction, useSaveItem } from "../../queries/library";
import { turnedOn, useTurnModels } from "./model-switch";
import { type Card } from "./model-view";
import { MarkReviewed } from "./review";
import { BulkButton } from "./selection";

/** What a model selection can do at once, A–Z. */
export function ModelBulk(props: {
  cards: Card[];
  savedOf: (id: string) => LibraryEntry | undefined;
  /** A model's record to change, made where it has none. */
  recordOf: (m: Card) => LibraryEntry;
  uncensoredOf: (id: string) => boolean;
  namedUncensored: (id: string) => boolean;
}) {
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
  const flag = (on: boolean) => {
    for (const m of markable())
      void save.mutate({ ...props.recordOf(m), uncensored: on }).catch(() => {});
  };
  const resident = () => props.cards.filter((m) => m.state === "resident");
  return (
    <>
      <MarkReviewed records={props.cards.map((m) => props.savedOf(m.id))} />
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
