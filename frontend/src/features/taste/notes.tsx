import { Ellipsis, Pencil, Trash2 } from "lucide";

import type { TasteNote } from "../../api/types.gen";
import { dayLabel } from "../../lib/format";
import { hasPlugin, useMe } from "../../queries/settings";
import { useRemoveNote, useSaveNote } from "../../queries/taste";
import { Button } from "../../ui/button";
import { askText } from "../../ui/dialogs";
import { Empty } from "../../ui/empty";
import { Group, Preview } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Row } from "../../ui/row";

/** Notes on your taste, written here or by Chat, which Dream draws on, each with a menu to edit or remove it. */
export function Notes(props: { notes: TasteNote[] }) {
  const save = useSaveNote();
  const remove = useRemoveNote();
  const me = useMe();
  // Names only the plugins that are on.
  const hint = () => {
    const chat = hasPlugin(me, "chat"),
      dream = hasPlugin(me, "dream");
    const readers =
      dream && chat
        ? "Dream reads the latest two and Chat the latest five"
        : dream
          ? "Dream reads the latest two"
          : chat && "Chat reads the latest five";
    return `What you${chat ? " or Chat" : ""} noted about your taste.${
      readers ? ` Where Taste applies, ${readers}.` : ""
    }`;
  };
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
        fallback={<Empty>Nothing yet.</Empty>}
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
              trigger={(p) => (
                <Button {...p} variant="ghost" label={`More for ${note.text}`}>
                  <Icon of={Ellipsis} />
                </Button>
              )}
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
