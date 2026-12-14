import { For } from "solid-js";

import type { TasteNote } from "../../api/types.gen";
import { dayLabel } from "../../lib/format";
import { useRemoveNote } from "../../queries/taste";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { Group } from "../../ui/group";
import { Row } from "../settings/form";

/** What you told Chat about your taste, which Dream draws on, each with Remove. */
export function ChatNotes(props: { notes: TasteNote[] }) {
  const remove = useRemoveNote();
  return (
    <Group
      title="Chat Notes"
      hint="What you told Chat about your taste. Dream reads the latest two."
    >
      <For each={props.notes} fallback={<Empty>Nothing yet.</Empty>}>
        {(note) => (
          <Row label={note.text} hint={dayLabel(note.createdAt)}>
            <Button
              variant="tertiary"
              disabled={remove.isPending && remove.variables === note.id}
              onClick={() => remove.mutate(note.id)}
            >
              Remove
            </Button>
          </Row>
        )}
      </For>
    </Group>
  );
}
