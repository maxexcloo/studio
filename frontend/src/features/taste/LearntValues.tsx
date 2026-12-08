import { Button, Group, Menu, Stack, Text } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import type { TasteProfile } from "studio-web/taste";

import { menuWidth } from "../../theme";
import { compareNames } from "../../ui/compareNames";
import { icons } from "../../ui/icons";
import { PreviewList } from "../../ui/PreviewList";
import { maxNever, maxRefs, pick, useTasteEdit } from "./tasteEdit";

/** A learnt value; its kind is words, models, loras, shapes or tags. */
export type Learnt = { kind: string; value: string; name: string; score: number };

/** A learnt value's actions: Like, Dislike and, for words and tags, Never Include. */
export function MarkItems({
  kind,
  value,
  taste,
}: Pick<Learnt, "kind" | "value"> & { taste: TasteProfile }) {
  const edit = useTasteEdit();
  const own = taste.preferences;
  const full = (side: "likes" | "dislikes") => (own[side].refs?.length ?? 0) >= maxRefs;
  return (
    <>
      <Menu.Item
        leftSection={<icons.like size={16} />}
        disabled={full("likes")}
        onClick={() => edit.mutate(pick(taste, "likes", { id: value, kind }))}
      >
        Like
      </Menu.Item>
      <Menu.Item
        leftSection={<icons.dislike size={16} />}
        disabled={full("dislikes")}
        onClick={() => edit.mutate(pick(taste, "dislikes", { id: value, kind }))}
      >
        Dislike
      </Menu.Item>
      {(kind === "words" || kind === "tags") && (
        <Menu.Item
          leftSection={<icons.exclude size={16} />}
          disabled={(own.never?.length ?? 0) >= maxNever}
          onClick={() => edit.mutate({ never: [...(own.never ?? []), value] })}
        >
          Never Include
        </Menu.Item>
      )}
    </>
  );
}

/** One run of learnt values as chips, strongest first, each value's actions behind it. */
export function LearntValues({
  label,
  values,
  taste,
}: {
  label: string;
  values: Learnt[];
  taste: TasteProfile;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const key = ({ kind, value }: Learnt) => `${kind}:${value}`;
  return (
    <Stack gap={4}>
      <Text size="xs" fw={600} c="dimmed">
        {label}
      </Text>
      <PreviewList
        items={[...values].sort((a, b) => b.score - a.score || compareNames(a.name, b.name))}
      >
        {(shown) => (
          <Group gap={4}>
            {shown.map((learnt) => (
              <Menu
                key={key(learnt)}
                position="bottom-start"
                width={menuWidth}
                opened={open === key(learnt)}
                onChange={(opened) =>
                  setOpen((current) =>
                    opened ? key(learnt) : current === key(learnt) ? null : current,
                  )
                }
              >
                <Menu.Target>
                  <Button
                    size="compact-xs"
                    variant="default"
                    rightSection={<ChevronDown size={12} />}
                  >
                    {learnt.name}
                  </Button>
                </Menu.Target>
                <Menu.Dropdown inert={open !== key(learnt)}>
                  <MarkItems kind={learnt.kind} value={learnt.value} taste={taste} />
                </Menu.Dropdown>
              </Menu>
            ))}
          </Group>
        )}
      </PreviewList>
    </Stack>
  );
}
