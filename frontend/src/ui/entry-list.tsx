import { Pencil, Trash2 } from "lucide";

import { Button } from "./button";
import { askText } from "./dialogs";
import { Group, Preview } from "./group";
import { Icon } from "./icon";
import { Menu, type MenuItem, MoreButton } from "./menu";
import { Row, UseDefault } from "./row";

/** A box of short texts, each with a menu to edit or remove it, and New at its foot. */
export function EntryList(props: {
  title: string;
  /** What one entry is, as in `New Person`. */
  noun: string;
  empty: string;
  entries: string[];
  onSave: (entries: string[]) => void;
  /** Rows of its own for an entry's menu, below Edit. */
  menu?: (entry: string) => MenuItem[];
  /** Given while the list differs from its default, `Use Default` in its header puts it back. */
  onDefault?: () => void;
}) {
  const write = (index?: number) =>
    askText({
      title: `${index === undefined ? "New" : "Edit"} ${props.noun}`,
      label: props.noun,
      action: index === undefined ? "Add" : "Save",
      initial: index === undefined ? undefined : props.entries[index],
      maxLength: 200,
      run: (text) =>
        props.onSave(
          index === undefined
            ? [...props.entries, text]
            : props.entries.map((entry, i) => (i === index ? text : entry)),
        ),
    });
  return (
    <Group title={props.title} action={<UseDefault onDefault={props.onDefault} />}>
      <Preview
        items={props.entries.map((entry, index) => ({ entry, index }))}
        empty={props.empty}
        action={
          <Button size="sm" variant="secondary" onClick={() => write()}>
            New {props.noun}
          </Button>
        }
      >
        {({ entry, index }) => (
          <Row label={entry}>
            <Menu
              label={`${entry} Actions`}
              trigger={(p) => <MoreButton {...p} for={entry} />}
              items={[
                {
                  label: "Edit",
                  icon: <Icon of={Pencil} />,
                  onSelect: () => write(index),
                },
                ...(props.menu?.(entry) ?? []),
                {
                  label: "Remove",
                  icon: <Icon of={Trash2} />,
                  divider: true,
                  onSelect: () => props.onSave(props.entries.filter((_, i) => i !== index)),
                },
              ]}
            />
          </Row>
        )}
      </Preview>
    </Group>
  );
}
