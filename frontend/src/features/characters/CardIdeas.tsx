import { ActionIcon, Group, Menu, getDefaultZIndex } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { post } from "../../api";
import { menuWidth } from "../../theme";
import type { ReferenceAsset } from "../../types";
import { type Action, ActionMenuItems } from "../../ui/ActionBar";
import { compareNames } from "../../ui/DataTable";
import { icons } from "../../ui/icons";
import { assistMenu, proposalUndo, suggested } from "../generation/AskChange";
import { CustomDialog } from "../generation/CustomDialog";

// Above the card's dialog, which sits over the desktop References popover (CardDialog).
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
  const client = useQueryClient();
  const [requested, setRequested] = useState(false);
  const [custom, setCustom] = useState(false);
  const [picked, setPicked] = useState<{ before: string; after: string; how: string } | null>(null);
  const assetIds = images.map((asset) => asset.id);
  const ask = (body: { request?: string; avoid?: string[] }) =>
    post<{ options: string[] }>("/api/assistant/cards/ideas", { field: "name", assetIds, ...body });
  const queryKey = ["card-ideas", "name", ...assetIds];
  const ideas = useQuery({
    queryKey,
    queryFn: () => ask({}),
    enabled: requested,
    staleTime: Infinity,
  });
  const standing = picked && value === picked.after ? picked : null;
  const pick = (idea: string, how: string) => {
    setPicked({ before: standing ? standing.before : value, after: idea, how });
    onChange(idea);
  };
  const again = useMutation({
    mutationFn: (request?: string) => ask({ request, avoid: ideas.data?.options }),
    onSuccess: (answer, request) => {
      client.setQueryData(queryKey, answer);
      if (request) pick(answer.options[0], "Custom");
    },
  });
  const options = [...(ideas.data?.options ?? [])].sort(compareNames).map((idea): Action => ({
    id: `idea:${idea}`,
    label: idea,
    onClick: () => pick(idea, "Suggest"),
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
            answered: Boolean(ideas.data || ideas.error || again.error),
            failure: again.error?.message || ideas.error?.message,
            onRefresh: () => again.mutate(undefined),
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
        onSend={(request) => again.mutate(request)}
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
