import { Pencil, Trash2 } from "lucide";

import { Button } from "../../ui/button";
import { askText } from "../../ui/dialogs";
import { Group, Preview } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Menu, MoreButton } from "../../ui/menu";
import { Row } from "../../ui/row";

/** The people Dream's taste ideas draw from, each with a menu to edit or remove them. */
export function Cast(props: { cast: string[]; onSave: (cast: string[]) => void }) {
  const write = (index?: number) =>
    askText({
      title: index === undefined ? "New Person" : "Edit Person",
      label: "Person",
      action: index === undefined ? "Add" : "Save",
      initial: index === undefined ? undefined : props.cast[index],
      run: (text) =>
        props.onSave(
          index === undefined
            ? [...props.cast, text]
            : props.cast.map((person, i) => (i === index ? text : person)),
        ),
    });
  return (
    <Group
      title="Cast"
      hint="People Dream casts in ideas from your likes, so faces, hair and builds vary. Dream adds new people while there are fewer than five."
    >
      <Preview
        items={props.cast.map((person, index) => ({ person, index }))}
        empty="No People"
        action={
          <Button size="sm" variant="secondary" onClick={() => write()}>
            New Person
          </Button>
        }
      >
        {({ person, index }) => (
          <Row label={person}>
            <Menu
              label={`${person} Actions`}
              trigger={(p) => <MoreButton {...p} for={person} />}
              items={[
                {
                  label: "Edit",
                  icon: <Icon of={Pencil} />,
                  onSelect: () => write(index),
                },
                {
                  label: "Remove",
                  icon: <Icon of={Trash2} />,
                  divider: true,
                  onSelect: () => props.onSave(props.cast.filter((_, i) => i !== index)),
                },
              ]}
            />
          </Row>
        )}
      </Preview>
    </Group>
  );
}
