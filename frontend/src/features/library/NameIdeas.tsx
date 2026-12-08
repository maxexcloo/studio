import { Button, Menu, Stack, TextInput } from "@mantine/core";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { api } from "studio-web";
import { libraryKeys } from "studio-web/library";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { PhoneModal } from "../../ui/PhoneModal";

const ask = (assetIds: number[], request = "", avoid: string[] = []) =>
  api.request("POST /api/plugins/library/people/ideas", { body: { assetIds, avoid, request } });

/** Names the vision assistant reads from a person's first four images, kept per image set. */
export const personIdeasQuery = (images: number[]) => {
  const assetIds = images.slice(0, 4);
  return queryOptions({
    queryFn: () => ask(assetIds),
    queryKey: libraryKeys.personIdeas(assetIds),
  });
};

/**
 * Suggest Name: names for the person's images, asked when the menu opens. A pick replaces the name,
 * with Undo first in the menu until the name next changes; Refresh asks for names other than those
 * shown, and Custom… asks for a kind of name and applies the first answer.
 */
export function NameIdeas({
  images,
  name,
  onName,
}: {
  images: number[];
  name: string;
  onName: (name: string) => void;
}) {
  const client = useQueryClient();
  const query = personIdeasQuery(images);
  const [opened, setOpened] = useState(false);
  const [custom, setCustom] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ before: string; after: string } | null>(null);
  const ideas = useQuery({ ...query, enabled: opened, retry: false });
  const shown = ideas.data?.options ?? [];
  const standing = picked?.after === name ? picked : null;
  const pick = (idea: string) => {
    setPicked({ before: standing ? standing.before : name, after: idea });
    onName(idea);
  };
  const assetIds = images.slice(0, 4);
  const refresh = useMutation({
    mutationFn: () => ask(assetIds, "", shown),
    onSuccess: (answer) => client.setQueryData(query.queryKey, answer),
  });
  const request = useMutation({
    meta: { inlineError: true },
    mutationFn: (text: string) => ask(assetIds, text, shown),
    onSuccess: ({ options }) => {
      if (options?.[0]) pick(options[0]);
      setCustom(null);
    },
  });
  const failure = refresh.error ?? ideas.error;
  return (
    <>
      <Menu opened={opened} onChange={setOpened} position="bottom-start">
        <Menu.Target>
          <Button
            size="compact-sm"
            variant="subtle"
            w="fit-content"
            leftSection={<icons.assistant size={16} />}
            rightSection={<ChevronDown size={12} />}
          >
            Suggest Name
          </Button>
        </Menu.Target>
        <Menu.Dropdown>
          {standing && (
            <>
              <Menu.Item
                leftSection={<icons.undo size={16} />}
                onClick={() => {
                  onName(standing.before);
                  setPicked(null);
                }}
              >
                Undo
              </Menu.Item>
              <Menu.Divider />
            </>
          )}
          {ideas.isFetching || refresh.isPending ? (
            <LoadingState label="Suggesting Names" />
          ) : failure ? (
            <Menu.Label>{failure.message}</Menu.Label>
          ) : (
            [...shown].sort().map((idea) => (
              <Menu.Item key={idea} onClick={() => pick(idea)}>
                {idea}
              </Menu.Item>
            ))
          )}
          <Menu.Divider />
          <Menu.Item onClick={() => setCustom("")}>Custom…</Menu.Item>
          <Menu.Item
            leftSection={<icons.refresh size={16} />}
            closeMenuOnClick={false}
            disabled={ideas.isFetching || refresh.isPending}
            onClick={() => refresh.mutate()}
          >
            Refresh
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
      <PhoneModal opened={custom !== null} onClose={() => setCustom(null)} title="Custom Name">
        <Stack gap="md">
          <TextInput
            aria-label="Request"
            placeholder="What kind of name, like “short and Japanese”"
            data-autofocus
            value={custom ?? ""}
            error={request.error?.message}
            onChange={(event) => setCustom(event.currentTarget.value)}
          />
          <DialogFooter pending={request.isPending} onCancel={() => setCustom(null)}>
            <Button
              disabled={!custom?.trim() || request.isPending}
              onClick={() => request.mutate(custom ?? "")}
            >
              Ask
            </Button>
          </DialogFooter>
        </Stack>
      </PhoneModal>
    </>
  );
}
