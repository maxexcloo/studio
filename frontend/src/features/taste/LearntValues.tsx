import { Button, Group, Menu, Stack, Text } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import type { TasteProfile } from "studio-web/taste";

import { menuWidth } from "../../theme";
import { compareNames } from "../../ui/compareNames";
import { icons } from "../../ui/icons";
import { PreviewList } from "../../ui/PreviewList";
import { type MarkKind, markAs, useTasteEdit } from "./tasteEdit";

/** How many of each kind Favourites and Prefer Less hold (internal/plugins/taste/profile.go). */
const limits: Record<MarkKind, number> = { loras: 8, models: 8, shapes: 6, tags: 12, words: 12 };
const maxExclusions = 40;

export type Learnt = { kind: MarkKind; value: string; name: string; score: number };

/** A learnt value's actions: Add to Favourites, Prefer Less and, for words and tags, Add to Exclusions. */
export function MarkItems({
  kind,
  value,
  taste,
}: Pick<Learnt, "kind" | "value"> & { taste: TasteProfile }) {
  const edit = useTasteEdit();
  const own = taste.preferences;
  const full = (list: "favourites" | "less") => (own[list][kind]?.length ?? 0) >= limits[kind];
  return (
    <>
      <Menu.Item
        leftSection={<icons.pin size={16} />}
        disabled={full("favourites")}
        onClick={() => edit.mutate(markAs("favourites", kind, value))}
      >
        Add to Favourites
      </Menu.Item>
      <Menu.Item
        leftSection={<icons.less size={16} />}
        disabled={full("less")}
        onClick={() => edit.mutate(markAs("less", kind, value))}
      >
        Prefer Less
      </Menu.Item>
      {(kind === "words" || kind === "tags") && (
        <Menu.Item
          leftSection={<icons.exclude size={16} />}
          disabled={(own.exclusions?.length ?? 0) >= maxExclusions}
          onClick={() => edit.mutate({ exclusions: { add: [value] } })}
        >
          Add to Exclusions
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
