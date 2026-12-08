import { Group, Pill, Stack, TagsInput, UnstyledButton } from "@mantine/core";
import { useDebouncedCallback } from "@mantine/hooks";
import { useMemo, useState } from "react";
import type { TasteProfile } from "studio-web/taste";
import type { TasteRef } from "studio-web/types";

import { iconSizes } from "../../theme";
import { icons } from "../../ui/icons";
import { TextBox } from "../../ui/TextBox";
import { useLoraCatalogue } from "../generation/composer/loraData";
import { useProfiles } from "../generation/composer/models";
import { shapeName, shapeRatio, shapes } from "./shapeName";
import { type Side, maxRefs, useTasteEdit } from "./tasteEdit";

/**
 * Names every model, LoRA and shape Likes and Dislikes offer, by group, and reads a name back as
 * the value it stands for; any other entry is a word.
 */
function useNames() {
  const { profiles } = useProfiles();
  const catalogue = useLoraCatalogue();
  return useMemo(() => {
    const groups = [
      {
        group: "Models",
        kind: "models",
        ids: profiles.map((profile) => profile.id),
        name: (id: string) => profiles.find((profile) => profile.id === id)?.name ?? id,
      },
      {
        group: "LoRAs",
        kind: "loras",
        ids: [...catalogue.keys()],
        name: (id: string) => catalogue.get(id)?.name ?? id,
      },
      { group: "Shapes", kind: "shapes", ids: shapes.map(shapeRatio), name: shapeName },
    ];
    const name = (ref: TasteRef) =>
      groups.find((group) => group.kind === ref.kind)?.name(ref.id) ?? ref.id;
    const byName = new Map(
      groups.flatMap(({ kind, ids }) =>
        ids.map((id) => [name({ id, kind }).toLowerCase(), { id, kind }] as const),
      ),
    );
    const data = groups.map(({ group, kind, ids }) => ({
      group,
      items: [...new Set(ids.map((id) => name({ id, kind })))],
    }));
    return { data, name, find: (text: string) => byName.get(text.toLowerCase()) };
  }, [profiles, catalogue]);
}

/**
 * Likes or Dislikes: the person's own words, saved as they type, and the entries they add: words,
 * or models, LoRAs and shapes picked by name. A Dislike tapped is marked never.
 */
export function TasteSide({
  side,
  label,
  description,
  taste,
}: {
  side: Side;
  label: string;
  description: string;
  taste: TasteProfile;
}) {
  const edit = useTasteEdit();
  const refs = taste.preferences[side].refs ?? [];
  const [text, setText] = useState(taste.preferences[side].text);
  const saveText = useDebouncedCallback(
    (value: string) => edit.mutate({ [side]: { refs, text: value } }),
    { delay: 600, flushOnUnmount: true },
  );
  const names = useNames();
  const named = new Map(refs.map((ref) => [names.name(ref), ref]));
  const save = (next: TasteRef[]) => {
    saveText.cancel();
    edit.mutate({ [side]: { refs: next, text } });
  };
  return (
    <Stack gap="xs">
      <TextBox
        label={label}
        description={description}
        value={text}
        onChange={(value) => {
          setText(value);
          saveText(value);
        }}
        autosize
        minRows={2}
        maxLength={4000}
      />
      <TagsInput
        aria-label={`${label}: Entries`}
        placeholder={refs.length ? undefined : "Add a word, model, LoRA or shape"}
        data={names.data}
        // The suggestions' overlay would take the first tap on a pill's Never.
        comboboxProps={{ withOverlay: false }}
        value={[...named.keys()]}
        maxTags={maxRefs}
        maxLength={80}
        onChange={(values) =>
          save(
            values.map(
              (value) => named.get(value) ?? names.find(value) ?? { id: value, kind: "words" },
            ),
          )
        }
        renderPill={
          side === "dislikes"
            ? ({ value, onRemove }) => {
                const never = Boolean(value && named.get(value)?.never);
                return (
                  <Pill
                    withRemoveButton
                    onRemove={onRemove}
                    c={never ? "red" : undefined}
                    removeButtonProps={{ "aria-label": `Remove ${value}` }}
                  >
                    <UnstyledButton
                      fz="inherit"
                      c="inherit"
                      aria-label={`Never ${value}`}
                      aria-pressed={never}
                      // Keeps the field's focus, so its typed entry stays as it is.
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() =>
                        save(
                          refs.map((ref) =>
                            ref === named.get(value!) ? { ...ref, never: !never } : ref,
                          ),
                        )
                      }
                    >
                      <Group component="span" gap="2xs" wrap="nowrap">
                        {never && <icons.exclude size={iconSizes.xs} />}
                        {value}
                      </Group>
                    </UnstyledButton>
                  </Pill>
                );
              }
            : undefined
        }
      />
    </Stack>
  );
}
