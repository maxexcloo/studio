import { Alert, Button, Group } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { plural } from "../../../../shared/plural";
import { tierNames } from "../../../../shared/profiles";
import { api } from "../../api";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { compareNames } from "../../ui/DataTable";
import { formatDateTime } from "../../ui/dates";
import { EmptyState } from "../../ui/EmptyState";
import { LoadingState } from "../../ui/LoadingState";
import { PreviewList } from "../../ui/PreviewList";
import { SettingRow } from "../../ui/SettingRows";
import { modelsQuery } from "../generation/GenerationProvider";
import { type RememberedChat, chatChoicesQuery, projectsQuery } from "./queries";

/**
 * Settings › Taste › Chat Choices: what each chat's later generate calls keep, each with Clear. A
 * kept model runs as named; a kept speed lets Studio pick the model; neither, Studio picks both.
 */
export function ChatChoices() {
  const client = useQueryClient();
  const chats = useQuery(chatChoicesQuery);
  const models = useQuery(modelsQuery);
  const projects = useQuery(projectsQuery).data;
  const [clearing, setClearing] = useState(false);
  const clear = useMutation({
    mutationFn: (chat: string | null) =>
      api<{ chats: RememberedChat[] }>(
        chat ? `/api/chat-choices/${encodeURIComponent(chat)}` : "/api/chat-choices",
        {
          method: "DELETE",
        },
      ),
    onSuccess: (next) => {
      client.setQueryData(chatChoicesQuery.queryKey, next);
      setClearing(false);
    },
  });
  const model = (label: string, choice: RememberedChat["image"]) =>
    choice &&
    `${label} ${
      "tier" in choice
        ? `any ${tierNames[choice.tier] ?? choice.tier} model`
        : models.data?.profiles.find((profile) => profile.id === choice.profile_id)?.label ||
          choice.profile_id
    }`;
  const project = (chat: string) => {
    const id = projects?.chats.find((entry) => entry.chat === chat)?.projectId;
    const name = projects?.projects.find((entry) => entry.id === id)?.name;
    return name && `Project: ${name}`;
  };
  const title = (choices: RememberedChat) => choices.title || `Chat ${choices.chat.slice(0, 8)}`;
  const items = [...(chats.data?.chats ?? [])].sort((a, b) => compareNames(title(a), title(b)));
  return (
    <>
      {chats.isPending && <LoadingState label="Loading Chat Choices" />}
      {chats.data && !chats.data.chats.length && <EmptyState inline>No chat choices.</EmptyState>}
      {items.length > 0 && (
        <Group justify="flex-end">
          <Button
            size="compact-sm"
            variant="default"
            disabled={clear.isPending}
            onClick={() => setClearing(true)}
          >
            Clear All
          </Button>
        </Group>
      )}
      <ConfirmDialog
        opened={clearing}
        title="Clear All Chat Choices"
        action="Clear All"
        pending={clear.isPending}
        error={clear.error?.message}
        onConfirm={() => clear.mutate(null)}
        onClose={() => {
          clear.reset();
          setClearing(false);
        }}
      >
        Clear the models, references and settings Studio remembers for your chats.
      </ConfirmDialog>
      {items.length ? (
        <PreviewList items={items}>
          {(shown) => (
            <div>
              {shown.map((choices) => (
                <SettingRow
                  key={choices.chat}
                  label={<span style={{ overflowWrap: "anywhere" }}>{title(choices)}</span>}
                  description={[
                    model("Images:", choices.image),
                    model("Videos:", choices.video),
                    project(choices.chat),
                    choices.loras === false && "No LoRAs",
                    choices.count && `${choices.count} of each prompt`,
                    choices.references &&
                      `${plural(choices.references.count, "reference")} until ${formatDateTime(choices.references.until)}`,
                    `Last used ${formatDateTime(choices.at)}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                >
                  <Button
                    size="compact-sm"
                    variant="default"
                    disabled={clear.isPending}
                    onClick={() => clear.mutate(choices.chat)}
                  >
                    Clear
                  </Button>
                </SettingRow>
              ))}
            </div>
          )}
        </PreviewList>
      ) : null}
      {chats.error && <Alert color="red">{chats.error.message}</Alert>}
    </>
  );
}
