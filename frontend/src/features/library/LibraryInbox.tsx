import {
  Alert,
  Button,
  Checkbox,
  Group,
  Image,
  Paper,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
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
import { selectable } from "../../ui/selectable";
import { TextBox } from "../../ui/TextBox";
import { CardDialog, CardForm } from "../characters/CardImages";
import { followed, viewerPath } from "../gallery/viewerLink";
import { type CardSuggestion, cardInboxQuery } from "./queries";

type Decision = "accept" | "dismiss";
const inboxDecisions = ["inbox-decisions"] as const;
const decide = (
  { id, source }: CardSuggestion,
  action: Decision,
  edits?: { name: string; description: string },
) => post(`/api/card-inbox/${id}/${action}`, { sourceId: source.id, ...edits });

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
    mutationKey: inboxDecisions,
    meta: { inlineError: true },
    mutationFn: (action: Decision) =>
      decide(suggestion, action, action === "accept" ? { name, description } : undefined),
    onSuccess: (_result, action) => {
      close();
      client.setQueryData(
        cardInboxQuery.queryKey,
        (current) =>
          current && {
            ...current,
            suggestions: current.suggestions.filter(({ id }) => id !== suggestion.id),
          },
      );
      if (action === "accept") void client.invalidateQueries({ queryKey: [suggestion.kind] });
    },
    onSettled: () => {
      if (client.isMutating({ mutationKey: inboxDecisions }) === 1)
        void client.invalidateQueries({ queryKey: cardInboxQuery.queryKey });
    },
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
          { label: "Decline", disabled: review.isPending, onClick: () => review.mutate("dismiss") },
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
  const client = useQueryClient();
  const inbox = useQuery({ ...cardInboxQuery, enabled: active });
  const [search, setSearch] = useState("");
  const [reviewing, setReviewing] = useState<CardSuggestion | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [failure, setFailure] = useState("");
  const review = useMutation({
    mutationKey: inboxDecisions,
    mutationFn: async ({ cards, action }: { cards: CardSuggestion[]; action: Decision }) => {
      const results = await Promise.allSettled(cards.map((card) => decide(card, action)));
      return results.flatMap((result, index) =>
        result.status === "rejected" ? [{ card: cards[index], reason: result.reason }] : [],
      );
    },
    onMutate: async ({ cards }) => {
      setFailure("");
      const ids = new Set(cards.map(({ id }) => id));
      await client.cancelQueries({ queryKey: cardInboxQuery.queryKey });
      client.setQueryData(
        cardInboxQuery.queryKey,
        (current) =>
          current && {
            ...current,
            suggestions: current.suggestions.filter(({ id }) => !ids.has(id)),
          },
      );
    },
    onSuccess: (failures, { cards, action }) => {
      const failed = new Set(failures.map(({ card }) => card.id));
      const succeeded = cards.filter(({ id }) => !failed.has(id));
      const removed = new Set(succeeded.map(({ id }) => id));
      setSelection((current) => current.filter((id) => !removed.has(id)));
      if (failures.length) {
        client.setQueryData(cardInboxQuery.queryKey, (current) => ({
          suggestions: [
            ...failures.map(({ card }) => card),
            ...(current?.suggestions ?? []).filter(({ id }) => !failed.has(id)),
          ],
        }));
        const { reason } = failures[0];
        setFailure(
          failures.length === 1 && reason instanceof Error
            ? reason.message
            : `Couldn't review ${failures.length} suggestions. Try again.`,
        );
      }
      if (action === "accept")
        for (const kind of new Set(succeeded.map((card) => card.kind)))
          void client.invalidateQueries({ queryKey: [kind] });
    },
    onSettled: () => {
      if (client.isMutating({ mutationKey: inboxDecisions }) === 1)
        void client.invalidateQueries({ queryKey: cardInboxQuery.queryKey });
    },
  });
  const query = search.trim().toLowerCase();
  const suggestions = inbox.data?.suggestions.filter(({ name, kind, description }) =>
    `${name} ${cardKinds[kind].name} ${description}`.toLowerCase().includes(query),
  );
  const selected = inbox.data?.suggestions.filter(({ id }) => selection.includes(id)) ?? [];
  const visible = suggestions?.map(({ id }) => id) ?? [];
  const allVisible = visible.length > 0 && visible.every((id) => selection.includes(id));
  const close = () => setReviewing(null);
  return (
    <Stack gap="md">
      <SectionHeader heading={heading}>
        <SectionToolbar label="Inbox" query={search} onQueryChange={setSearch} />
      </SectionHeader>
      {(visible.length > 0 || selected.length > 0) && (
        <Group gap="sm" justify="space-between">
          <Checkbox
            label="Select All"
            checked={allVisible}
            indeterminate={!allVisible && visible.some((id) => selection.includes(id))}
            disabled={!visible.length}
            onChange={() =>
              setSelection((current) =>
                allVisible
                  ? current.filter((id) => !visible.includes(id))
                  : [...new Set([...current, ...visible])],
              )
            }
          />
          {selected.length > 0 && (
            <Group gap="xs">
              <Text size="sm" c="dimmed">
                {selected.length} Selected
              </Text>
              <Button size="compact-sm" variant="subtle" onClick={() => setSelection([])}>
                Clear
              </Button>
              <Button
                size="compact-sm"
                variant="default"
                onClick={() => review.mutate({ cards: selected, action: "dismiss" })}
              >
                Decline Selected
              </Button>
              <Button
                size="compact-sm"
                onClick={() => review.mutate({ cards: selected, action: "accept" })}
              >
                Accept Selected
              </Button>
            </Group>
          )}
        </Group>
      )}
      {failure && <Alert color="red">{failure}</Alert>}
      {inbox.isError && (
        <Alert color="red">
          <Group justify="space-between">
            <Text size="sm">{inbox.error.message}</Text>
            <Button
              variant="default"
              size="compact-sm"
              disabled={inbox.isFetching}
              onClick={() => void inbox.refetch()}
            >
              Retry
            </Button>
          </Group>
        </Alert>
      )}
      {inbox.isPending ? (
        <LoadingState label="Loading Inbox" view />
      ) : !suggestions?.length ? (
        !inbox.isError && (
          <EmptyState>{query ? "No matching suggestions." : "No suggestions."}</EmptyState>
        )
      ) : (
        <Stack gap="sm">
          {suggestions.map((suggestion) => {
            const checked = selection.includes(suggestion.id);
            const choose = (next: boolean) =>
              setSelection((current) =>
                next ? [...current, suggestion.id] : current.filter((id) => id !== suggestion.id),
              );
            return (
              <Paper
                key={suggestion.id}
                p="sm"
                withBorder
                {...selectable(checked, () => choose(!checked))}
              >
                <Group gap="sm" align="flex-start" wrap="nowrap">
                  <Checkbox
                    aria-label={`Select ${suggestion.name}`}
                    checked={checked}
                    onChange={({ currentTarget }) => choose(currentTarget.checked)}
                  />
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
                      <Button
                        size="compact-sm"
                        variant="subtle"
                        onClick={() => setReviewing(suggestion)}
                      >
                        Review
                      </Button>
                      <Button
                        size="compact-sm"
                        variant="default"
                        onClick={() => review.mutate({ cards: [suggestion], action: "dismiss" })}
                      >
                        Decline
                      </Button>
                      <Button
                        size="compact-sm"
                        variant="default"
                        onClick={() => review.mutate({ cards: [suggestion], action: "accept" })}
                      >
                        Accept
                      </Button>
                    </Group>
                  </Stack>
                </Group>
              </Paper>
            );
          })}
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
