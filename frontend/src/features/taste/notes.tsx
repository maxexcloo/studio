import type { TasteNote } from "../../api/types.gen";
import { dayLabel } from "../../lib/format";
import { useRemoveNote, useSaveNote } from "../../queries/taste";
import { Button } from "../../ui/button";
import { askText } from "../../ui/dialogs";
import { Empty } from "../../ui/empty";
import { Group, Preview } from "../../ui/group";
import { Row } from "../../ui/row";

/** Notes on your taste, written here or by Chat, which Dream draws on, each with Edit and Remove. */
export function Notes(props: { notes: TasteNote[] }) {
  const save = useSaveNote();
  const remove = useRemoveNote();
  const write = (note?: TasteNote) =>
    askText({
      title: note ? "Edit Note" : "New Note",
      label: "Note",
      action: note ? "Save" : "Add",
      initial: note?.text,
      long: true,
      run: (text) => save.mutate({ id: note?.id, text }),
    });
  return (
    <Group
      title="Notes"
      hint="What you or Chat noted about your taste. Where Taste applies, Dream reads the latest two and Chat the latest five."
    >
      <Preview
        items={props.notes}
        fallback={<Empty>Nothing yet.</Empty>}
        action={
          <Button size="sm" variant="secondary" onClick={() => write()}>
            New Note
          </Button>
        }
      >
        {(note) => (
          <Row label={note.text} hint={dayLabel(note.createdAt)}>
            <Button
              variant="tertiary"
              aria-label={`Edit ${note.text}`}
              disabled={save.isPending && save.variables?.id === note.id}
              onClick={() => write(note)}
            >
              Edit
            </Button>
            <Button
              variant="tertiary"
              aria-label={`Remove ${note.text}`}
              disabled={remove.isPending && remove.variables === note.id}
              onClick={() => remove.mutate(note.id)}
            >
              Remove
            </Button>
          </Row>
        )}
      </Preview>
    </Group>
  );
}
