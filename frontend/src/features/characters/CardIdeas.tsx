import { ActionIcon, Group, Menu, getDefaultZIndex } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import type { ReferenceAsset } from "../../../../shared/media";
import { menuWidth } from "../../theme";
import { type Action, ActionMenuItems } from "../../ui/ActionBar";
import { compareNames } from "../../ui/DataTable";
import { icons } from "../../ui/icons";
import { assistMenu, proposalUndo, suggested } from "../generation/AskChange";
import { CustomDialog } from "../generation/CustomDialog";
import { personIdeasQuery, requestPersonIdeas } from "./queries";

// Above the card's dialog, which sits over the desktop References popover.
const zIndex = getDefaultZIndex("overlay") + 1;

/**
 * A character's Name AI menu: Suggestions of names written from the `images` the text model reads,
 * asked for when it opens, then Custom… to say what to write and Refresh for others. A pick replaces
 * the field in place, with Undo first in this menu until the field next changes.
 */
function useCardIdeas({
  images,
  value,
  onChange,
}: {
  images: ReferenceAsset[];
  value: string;
  onChange: (value: string) => void;
}) {
  const [requested, setRequested] = useState(false);
  const [custom, setCustom] = useState(false);
  const [picked, setPicked] = useState<{ before: string; after: string } | null>(null);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const assetIds = images.map((asset) => asset.id);
  const assetKey = JSON.stringify(assetIds);
  const ideas = useQuery({
    ...personIdeasQuery(assetIds),
    enabled: requested,
  });
  const currentOptions = answers[assetKey] ?? ideas.data?.options;
  const standing = picked && value === picked.after ? picked : null;
  const pick = (idea: string) => {
    setPicked({ before: standing ? standing.before : value, after: idea });
    onChange(idea);
  };
  const again = useMutation({
    mutationFn: ({ ids, request, avoid }: { ids: string[]; request?: string; avoid?: string[] }) =>
      requestPersonIdeas(ids, { request, avoid }),
    onSuccess: (answer, { ids, request }) => {
      const key = JSON.stringify(ids);
      setAnswers((previous) => ({ ...previous, [key]: answer.options }));
      if (request && assetKey === key) pick(answer.options[0]);
    },
  });
  const requestIdeas = (request?: string) =>
    again.mutate({ ids: assetIds, request, avoid: currentOptions });
  const options = [...(currentOptions ?? [])].sort(compareNames).map((idea): Action => ({
    id: `idea:${idea}`,
    label: idea,
    onClick: () => pick(idea),
  }));
  return {
    action: {
      id: "card-ideas",
      label: "Suggest Name",
      icon: icons.assistant,
      heading: false,
      menu: [
        ...proposalUndo(
          standing &&
            (() => {
              onChange(standing.before);
              setPicked(null);
            }),
        ),
        ...assistMenu({
          suggestions: suggested(options, {
            loading: again.isPending || ideas.isFetching,
            answered: Boolean(currentOptions || ideas.error || again.error),
            failure: again.error?.message || ideas.error?.message,
            onRefresh: () => requestIdeas(),
          }),
          templates: [],
          custom: [
            {
              id: "custom",
              label: "Custom…",
              icon: icons.custom,
              onClick: () => setCustom(true),
            },
          ],
          others: [],
          last: [],
        }),
      ],
      onOpen: () => setRequested(true),
    } satisfies Action,
    dialog: (
      <CustomDialog
        opened={custom}
        onClose={() => setCustom(false)}
        title="Custom Name"
        zIndex={zIndex}
        action="Ask"
        label="Request"
        placeholder="What kind of name, like “short and Japanese”"
        onSend={requestIdeas}
      />
    ),
  };
}

/** The single-line Name field keeps its own suggestion picker, opened from the plain AI icon. */
export function CardIdeas(props: Parameters<typeof useCardIdeas>[0]) {
  const { action, dialog } = useCardIdeas(props);
  return (
    <Group gap={2} wrap="nowrap" pr={4}>
      <Menu position="bottom-end" width={menuWidth} zIndex={zIndex} onOpen={action.onOpen}>
        <Menu.Target>
          <ActionIcon variant="subtle" color="gray" aria-label={action.label}>
            <icons.assistant size={18} />
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          <ActionMenuItems groups={action.menu} />
        </Menu.Dropdown>
      </Menu>
      {dialog}
    </Group>
  );
}
