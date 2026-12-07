import { Alert, Button, Radio, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { libraryQueries } from "studio-web/library";

import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { EmptyState } from "../../ui/EmptyState";
import { LoadingState } from "../../ui/LoadingState";
import { PhoneModal } from "../../ui/PhoneModal";
import { SettingGroup } from "../../ui/SettingRows";
import { type LibraryEntry, useMergeEntries } from "./entries";

/** The records of `kind` that share a name, by that name. */
export function useDuplicates(kind: string, enabled: boolean) {
  const groups = useQuery({ ...libraryQueries.duplicates(kind), enabled }).data ?? {};
  return Object.values(groups).filter((group): group is LibraryEntry[] => (group?.length ?? 0) > 1);
}

/** One group of same-named records: keep one, whose settings win, and fold the rest into it. */
function DuplicateGroup({ kind, group }: { kind: string; group: LibraryEntry[] }) {
  const [target, setTarget] = useState(group[0]!.id);
  const merge = useMergeEntries();
  const [confirming, setConfirming] = useState(false);
  const kept = group.find(({ id }) => id === target) ?? group[0]!;
  return (
    <SettingGroup title={group[0]!.name}>
      <Radio.Group aria-label={`Keep for ${group[0]!.name}`} value={target} onChange={setTarget}>
        <Stack gap="xs" py="xs">
          {group.map((entry) => (
            <Radio
              key={entry.id}
              value={entry.id}
              label={entry.id}
              description={`v${entry.version}`}
            />
          ))}
        </Stack>
      </Radio.Group>
      <Button
        variant="default"
        size="compact-sm"
        w="fit-content"
        onClick={() => {
          merge.reset();
          setConfirming(true);
        }}
      >
        Merge
      </Button>
      <ConfirmDialog
        opened={confirming}
        title="Merge Duplicates"
        action="Merge"
        pending={merge.isPending}
        error={merge.error?.message}
        onConfirm={() =>
          merge.mutate(
            { kind, sources: group.filter(({ id }) => id !== kept.id), target: kept },
            { onSuccess: () => setConfirming(false) },
          )
        }
        onClose={() => setConfirming(false)}
      >
        Merge {group.length - 1} into {kept.id}? The others are deleted.
      </ConfirmDialog>
    </SettingGroup>
  );
}

/** Models or legacy profiles that share a name, merged one group at a time. */
export function DuplicatesDialog({ kind, close }: { kind: string; close: () => void }) {
  const groups = useQuery(libraryQueries.duplicates(kind));
  const list = Object.values(groups.data ?? {}).filter(
    (group): group is LibraryEntry[] => (group?.length ?? 0) > 1,
  );
  return (
    <PhoneModal opened onClose={close} title="Duplicates" size="lg">
      <Stack gap="md">
        <Text size="sm" c="dimmed">
          Merging keeps the chosen record, adds the settings only the others have and deletes the
          others.
        </Text>
        {groups.error ? (
          <Alert color="red">{groups.error.message}</Alert>
        ) : groups.isPending ? (
          <LoadingState label="Loading Duplicates" />
        ) : list.length ? (
          list.map((group) => (
            <DuplicateGroup key={group.map(({ id }) => id).join()} kind={kind} group={group} />
          ))
        ) : (
          <EmptyState>No duplicates.</EmptyState>
        )}
        <DialogFooter>
          <Button onClick={close}>Done</Button>
        </DialogFooter>
      </Stack>
    </PhoneModal>
  );
}
