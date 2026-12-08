import { Button, Select } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, queries, settingsQueries } from "studio-web";

import { compareNames } from "../../ui/compareNames";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { SettingRow } from "../../ui/SettingRows";
import { useMultiUser } from "../auth/AccountGate";

/**
 * Settings › Workers › Delete Failed Items: removes failed and cancelled items, which the gallery
 * hides, for one account or every account in a multi-user Studio. An account deletes its own
 * failed items in the gallery, through its Failed quick select. `queue.cleared` refreshes counts.
 */
export function DeleteFailedItems() {
  const multiUser = useMultiUser();
  const accounts = useQuery({ ...queries.admin(), enabled: multiUser }).data?.accounts ?? [];
  const counts = useQuery(settingsQueries.failed()).data;
  const [owner, setOwner] = useState("all");
  const [confirming, setConfirming] = useState(false);
  const countOf = (id: string) =>
    id === "all"
      ? counts?.total
      : (counts?.owners?.find((entry) => String(entry.accountId) === id)?.count ?? 0);
  const owners = [
    { value: "all", label: "All Accounts" },
    ...accounts
      .map((account) => ({ value: String(account.id), label: account.name }))
      .sort((a, b) => compareNames(a.label, b.label)),
  ];
  const whose = !multiUser
    ? "all"
    : owner === "all"
      ? "every account's"
      : `${owners.find((entry) => entry.value === owner)?.label}'s`;
  const remove = useMutation({
    mutationFn: () =>
      api.request("DELETE /api/admin/failed", { query: owner === "all" ? {} : { owner } }),
    onSuccess: () => setConfirming(false),
  });
  return (
    <SettingRow
      wide={multiUser}
      label="Delete Failed Items"
      description={
        multiUser
          ? "Remove failed and cancelled items from one account's gallery, or every account's."
          : "Remove failed and cancelled items from the gallery."
      }
    >
      {multiUser && (
        <Select
          aria-label="Whose Failed Items"
          data={owners.map(({ value, label }) => {
            const count = countOf(value);
            return { value, label: count === undefined ? label : `${label} (${count})` };
          })}
          value={owner}
          allowDeselect={false}
          searchable={owners.length > 8}
          onChange={(value) => value && setOwner(value)}
        />
      )}
      <Button
        size="compact-sm"
        color="red"
        variant="light"
        disabled={!countOf(owner)}
        onClick={() => setConfirming(true)}
      >
        Delete
      </Button>
      <ConfirmDialog
        opened={confirming}
        title="Delete Failed Items"
        action="Delete"
        pending={remove.isPending}
        onConfirm={() => remove.mutate()}
        onClose={() => setConfirming(false)}
      >
        Remove {whose} failed and cancelled items from the gallery?
      </ConfirmDialog>
    </SettingRow>
  );
}
