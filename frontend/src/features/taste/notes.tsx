import { Pencil, Trash2 } from "lucide";

import type { TasteNote } from "../../api/types.gen";
import { dayLabel } from "../../lib/format";
import { hasPlugin, useMe } from "../../queries/settings";
import { useRemoveNote, useSaveNote } from "../../queries/taste";
import { Button } from "../../ui/button";
import { askText } from "../../ui/dialogs";
import { Group, Preview } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Menu, MoreButton } from "../../ui/menu";
import { Row } from "../../ui/row";

/** Notes on your taste, written here or by Chat, which Dream draws on, each with a menu to edit or remove it. */
export function Notes(props: { notes: TasteNote[] }) {
  const save = useSaveNote();
  const remove = useRemoveNote();
  const me = useMe();
  const hint = () => `What you${hasPlugin(me, "chat") ? " or Chat" : ""} noted about your taste.`;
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
    <Group title="Notes" hint={hint()}>
      <Preview
        items={props.notes}
        empty="No Notes"
        action={
          <Button size="sm" variant="secondary" onClick={() => write()}>
            New Note
          </Button>
        }
      >
        {(note) => (
          <Row label={note.text} hint={dayLabel(note.createdAt)}>
            <Menu
              label={`${note.text} Actions`}
              trigger={(p) => <MoreButton {...p} for={note.text} />}
              items={[
                { label: "Edit", icon: <Icon of={Pencil} />, onSelect: () => write(note) },
                {
                  label: "Remove",
                  icon: <Icon of={Trash2} />,
                  divider: true,
                  onSelect: () => remove.mutate(note.id),
                },
              ]}
            />
          </Row>
        )}
      </Preview>
    </Group>
  );
}
