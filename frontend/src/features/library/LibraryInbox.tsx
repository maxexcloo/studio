import { Alert, Button, Group, Image, Paper, Stack, Text, TextInput } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Link } from "react-router";

import { cardKinds, maxCardDescription, maxCardName } from "../../../../shared/characters";
import { titleCase } from "../../../../shared/titles";
import { post } from "../../api";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { EmptyState } from "../../ui/EmptyState";
import { LoadingState } from "../../ui/LoadingState";
import { SectionHeader, SectionToolbar } from "../../ui/SectionToolbar";
import { TextBox } from "../../ui/TextBox";
import { CardDialog, CardForm } from "../characters/CardImages";
import { followed, viewerPath } from "../gallery/viewerLink";
import { type CardSuggestion, cardInboxQuery } from "./queries";

function ReviewSuggestion({
  suggestion,
  close,
}: {
  suggestion: CardSuggestion;
  close: () => void;
}) {
  const [name, setName] = useState(suggestion.name);
  const [description, setDescription] = useState(suggestion.description);
  const client = useQueryClient();
  const review = useMutation({
    meta: { inlineError: true },
    mutationFn: (action: "accept" | "dismiss") =>
      post(`/api/card-inbox/${suggestion.id}/${action}`, {
        sourceId: suggestion.source.id,
        ...(action === "accept" && { name, description }),
      }),
    onSuccess: (_result, action) => {
      close();
      client.setQueryData(cardInboxQuery.queryKey, (current) =>
        current?.filter(({ id }) => id !== suggestion.id),
      );
      if (action === "accept") void client.invalidateQueries({ queryKey: [suggestion.kind] });
    },
    onSettled: () => client.invalidateQueries({ queryKey: cardInboxQuery.queryKey }),
  });

  return (
    <CardForm onSubmit={() => review.mutate("accept")}>
      {suggestion.provenance === "inferred" && (
        <Text size="sm" c="dimmed">
          Inferred from the source image. {suggestion.evidence}
        </Text>
      )}
      <TextInput
        label="Name"
        value={name}
        maxLength={maxCardName}
        onChange={(event) => setName(event.currentTarget.value)}
      />
      <TextBox
        label="Description"
        value={description}
        maxLength={maxCardDescription}
        onChange={setDescription}
        autosize
        minRows={2}
      />
      {review.error && <Alert color="red">{review.error.message}</Alert>}
      <DialogFooter
        pending={review.isPending}
        onCancel={close}
        secondary={[
          { label: "Dismiss", disabled: review.isPending, onClick: () => review.mutate("dismiss") },
        ]}
      >
        <Button type="submit" disabled={review.isPending || !name.trim() || !description.trim()}>
          Accept
        </Button>
      </DialogFooter>
    </CardForm>
  );
}

export function LibraryInbox({ heading, active }: { heading: ReactNode; active: boolean }) {
  const inbox = useQuery({ ...cardInboxQuery, enabled: active });
  const [search, setSearch] = useState("");
  const [reviewing, setReviewing] = useState<CardSuggestion | null>(null);
  const query = search.trim().toLowerCase();
  const suggestions = inbox.data?.filter(({ name, kind, description }) =>
    `${name} ${cardKinds[kind].name} ${description}`.toLowerCase().includes(query),
  );
  const close = () => setReviewing(null);
  return (
    <Stack gap="md">
      <SectionHeader heading={heading} singleLine>
        <SectionToolbar label="Inbox" query={search} onQueryChange={setSearch} />
      </SectionHeader>
      {inbox.isError ? (
        <Alert color="red">{inbox.error.message}</Alert>
      ) : inbox.isPending ? (
        <LoadingState label="Loading Inbox" view />
      ) : !suggestions?.length ? (
        <EmptyState>{query ? "No Matching Suggestions" : "No Suggestions"}</EmptyState>
      ) : (
        <Stack gap="sm">
          {suggestions.map((suggestion) => (
            <Paper key={suggestion.id} p="sm" withBorder>
              <Group gap="sm" align="flex-start" wrap="nowrap">
                <Image
                  src={suggestion.source.thumbnailUrl}
                  alt=""
                  loading="lazy"
                  w={72}
                  h={72}
                  radius="sm"
                  fit="cover"
                />
                <Stack gap="xs" flex={1} miw={0}>
                  <div>
                    <Text size="xs" c="dimmed" tt="capitalize">
                      {cardKinds[suggestion.kind].name}
                      {suggestion.provenance === "inferred" && " · Inferred"}
                    </Text>
                    <Text fw={600}>{suggestion.name}</Text>
                    <Text size="sm">{suggestion.description}</Text>
                  </div>
                  <Group gap="xs" justify="flex-end">
                    <Button
                      component={Link}
                      to={viewerPath({ id: suggestion.source.id, type: "image" })}
                      state={followed}
                      variant="subtle"
                      size="compact-sm"
                    >
                      View Source
                    </Button>
                    <Button size="compact-sm" onClick={() => setReviewing(suggestion)}>
                      Review
                    </Button>
                  </Group>
                </Stack>
              </Group>
            </Paper>
          ))}
        </Stack>
      )}
      <CardDialog
        opened={reviewing !== null}
        title={reviewing ? titleCase(`Review ${cardKinds[reviewing.kind].name}`) : ""}
        onClose={close}
      >
        {reviewing && <ReviewSuggestion key={reviewing.id} suggestion={reviewing} close={close} />}
      </CardDialog>
    </Stack>
  );
}
