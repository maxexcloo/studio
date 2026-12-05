import { Button, Menu, Modal, Stack, TextInput } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { api } from "studio-web";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";

const ask = (assetIds: number[], request = "", avoid: string[] = []) =>
  api.request("POST /api/plugins/library/people/ideas", { body: { assetIds, avoid, request } });

/**
 * Suggest Name: names the vision assistant reads from the person's first images, asked when the
 * menu opens. Custom… asks for a kind of name and applies the first answer.
 */
export function NameIdeas({
  images,
  onName,
}: {
  images: number[];
  onName: (name: string) => void;
}) {
  const assetIds = images.slice(0, 4);
  const [opened, setOpened] = useState(false);
  const [custom, setCustom] = useState<string | null>(null);
  const ideas = useQuery({
    enabled: opened,
    queryFn: () => ask(assetIds),
    queryKey: ["plugin", "library", "person-ideas", ...assetIds],
    staleTime: Infinity,
  });
  const request = useMutation({
    meta: { inlineError: true },
    mutationFn: (text: string) => ask(assetIds, text, ideas.data?.options ?? []),
    onSuccess: ({ options }) => {
      if (options?.[0]) onName(options[0]);
      setCustom(null);
    },
  });
  const options = [...(ideas.data?.options ?? [])].sort();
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
          {ideas.isFetching ? (
            <LoadingState label="Suggesting Names" />
          ) : ideas.error ? (
            <Menu.Label>{ideas.error.message}</Menu.Label>
          ) : (
            options.map((name) => (
              <Menu.Item key={name} onClick={() => onName(name)}>
                {name}
              </Menu.Item>
            ))
          )}
          <Menu.Divider />
          <Menu.Item onClick={() => setCustom("")}>Custom…</Menu.Item>
          <Menu.Item
            leftSection={<icons.refresh size={16} />}
            closeMenuOnClick={false}
            onClick={() => void ideas.refetch()}
          >
            Refresh
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
      <Modal opened={custom !== null} onClose={() => setCustom(null)} title="Custom Name">
        <Stack gap="md">
          <TextInput
            label="Request"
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
      </Modal>
    </>
  );
}
