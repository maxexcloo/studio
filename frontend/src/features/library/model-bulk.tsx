import { Show } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { useRadianceAction, useSaveItem } from "../../queries/library";
import { blank } from "./editor";
import { output, type Card } from "./model-view";
import { MarkReviewed } from "./review";
import { BulkButton } from "./selection";

/** What a model selection can do at once: Park, Pin or Unpin, Mark Reviewed and Uncensored. */
export function ModelBulk(props: {
  cards: Card[];
  savedOf: (id: string) => LibraryEntry | undefined;
  nameOf: (id: string) => string;
  uncensoredOf: (id: string) => boolean;
}) {
  const act = useRadianceAction();
  const save = useSaveItem();
  const each = (action: "park" | "pin" | "unpin", cards: Card[]) => {
    for (const m of cards) void act.mutate({ name: m.id, action }).catch(() => {});
  };
  const uncensored = () => props.cards.every((m) => props.uncensoredOf(m.id));
  // A model without a record gets one, as its editor would make.
  const flag = (on: boolean) => {
    for (const m of props.cards)
      void save
        .mutate({
          ...(props.savedOf(m.id) ?? {
            ...blank("models"),
            id: m.id,
            name: props.nameOf(m.id),
            data: { kind: output(m) ?? (m.capabilities?.chat ? "chat" : "image") },
          }),
          uncensored: on,
        })
        .catch(() => {});
  };
  const resident = () => props.cards.filter((m) => m.state === "resident");
  return (
    <>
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
      <MarkReviewed records={props.cards.map((m) => props.savedOf(m.id))} />
      <BulkButton
        pressed={uncensored()}
        onClick={() => {
          flag(!uncensored());
        }}
      >
        Uncensored
      </BulkButton>
    </>
  );
}
