import { MultiSelect, Stack } from "@mantine/core";
import { useDebouncedCallback } from "@mantine/hooks";
import { useMemo, useState } from "react";
import type { TasteProfile } from "studio-web/taste";
import type { TasteRef } from "studio-web/types";

import { TextBox } from "../../ui/TextBox";
import { useLoraCatalogue } from "../generation/composer/loraData";
import { useProfiles } from "../generation/composer/models";
import { shapeName, shapeRatio, shapes } from "./shapeName";
import { type Side, maxRefs, useTasteEdit } from "./tasteEdit";

const key = (ref: TasteRef) => `${ref.kind}:${ref.id}`;
const ref = (value: string): TasteRef => {
  const at = value.indexOf(":");
  return { id: value.slice(at + 1), kind: value.slice(0, at) };
};

/** The models, LoRAs and shapes Likes and Dislikes offer, by group, plus words and tags already picked. */
function useChoices(picked: TasteRef[]) {
  const { profiles } = useProfiles();
  const catalogue = useLoraCatalogue();
  return useMemo(() => {
    const groups = [
      {
        group: "Models",
        items: profiles.map((profile) => ({ label: profile.name, value: `models:${profile.id}` })),
      },
      {
        group: "LoRAs",
        items: [...catalogue].map(([id, info]) => ({ label: info.name, value: `loras:${id}` })),
      },
      {
        group: "Shapes",
        items: shapes.map((shape) => ({
          label: shapeName(shapeRatio(shape)),
          value: `shapes:${shapeRatio(shape)}`,
        })),
      },
    ];
    const offered = new Set(groups.flatMap((group) => group.items.map((item) => item.value)));
    const others = picked
      .filter((each) => !offered.has(key(each)))
      .map((each) => ({
        label: each.kind === "shapes" ? shapeName(each.id) : each.id,
        value: key(each),
      }));
    return others.length ? [...groups, { group: "Words & Tags", items: others }] : groups;
  }, [profiles, catalogue, picked]);
}

/** Likes or Dislikes: the person's own words, saved as they type, and the values they pick. */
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
  const picked = taste.preferences[side].refs ?? [];
  const [text, setText] = useState(taste.preferences[side].text);
  const saveText = useDebouncedCallback(
    (value: string) => edit.mutate({ [side]: { refs: picked, text: value } }),
    { delay: 600, flushOnUnmount: true },
  );
  const choices = useChoices(picked);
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
      <MultiSelect
        aria-label={`${label}: Models, LoRAs & Shapes`}
        placeholder={picked.length ? undefined : "Add models, LoRAs or shapes"}
        searchable
        hidePickedOptions
        data={choices}
        value={picked.map(key)}
        maxValues={maxRefs}
        onChange={(values) => {
          saveText.cancel();
          edit.mutate({ [side]: { refs: values.map(ref), text } });
        }}
      />
    </Stack>
  );
}
