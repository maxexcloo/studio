// Gallery upkeep: the description passes (captions for search, vectors for Similar) and every
// account's failed items.
import { useAdminState } from "@/data/admin";
import { useDescriptions, useFailedItems } from "@/data/studioAdmin";
import { confirm } from "@/ui/feedback";
import { FormView } from "@/ui/Form";
import type { Field } from "@/ui/types";

type Counts = { all: number; missing: number; outdated: number };

const count = (counts: Counts | undefined, on: boolean | undefined) =>
  on === false ? "Off" : counts ? `${counts.all - counts.missing} of ${counts.all}` : "…";

const detail = (counts: Counts | undefined) =>
  counts && `${counts.missing} Missing · ${counts.outdated} Outdated`;

export default function GalleryUpkeep() {
  const { current, run, unset } = useDescriptions();
  const failed = useFailedItems();
  const accounts = useAdminState().data?.accounts ?? [];
  const status = current.data;
  const idle = !status || run.isPending;
  const off = unset || (status && !status.captionsOn && !status.vectorsOn);
  const nameOf = (id: number) => accounts.find((account) => account.id === id)?.name ?? `#${id}`;

  const redoAll = async () => {
    const options = {
      confirm: "Describe All",
      message: "Every item is described again, which keeps Radiance busy for a while.",
      title: "Describe Every Item",
    };
    if (await confirm(options)) run.mutate("all");
  };
  const clearFailed = async () => {
    const total = failed.current.data?.total ?? 0;
    const options = {
      confirm: "Delete",
      message: "Failed and cancelled runs are removed for every account.",
      title: total === 1 ? "Delete 1 Failed Item" : `Delete ${total} Failed Items`,
    };
    if (await confirm(options)) failed.clear.mutate();
  };

  const owners: Field[] = (failed.current.data?.owners ?? []).map((owner) => ({
    id: `owner-${owner.accountId}`,
    kind: "value",
    label: nameOf(owner.accountId),
    value: String(owner.count),
  }));

  return (
    <FormView
      sections={[
        {
          fields: unset
            ? []
            : [
                {
                  description: detail(status?.captions),
                  id: "captions",
                  kind: "value",
                  label: "Captions",
                  value: count(status?.captions, status?.captionsOn),
                },
                {
                  description: detail(status?.vectors),
                  id: "vectors",
                  kind: "value",
                  label: "Similarity",
                  value: count(status?.vectors, status?.vectorsOn),
                },
                ...(status?.failed
                  ? [
                      {
                        id: "failed",
                        kind: "value" as const,
                        label: "Failed",
                        value: String(status.failed),
                      },
                    ]
                  : []),
                {
                  action: {
                    disabled: idle || off,
                    key: "missing",
                    onPress: () => run.mutate("missing"),
                    title: "Describe Missing",
                  },
                  id: "missing",
                  kind: "button",
                },
                {
                  action: {
                    disabled: idle || off,
                    key: "outdated",
                    onPress: () => run.mutate("outdated"),
                    title: "Describe Outdated",
                  },
                  id: "outdated",
                  kind: "button",
                },
                {
                  action: {
                    disabled: idle || off,
                    key: "all",
                    onPress: () => void redoAll(),
                    title: "Describe All",
                  },
                  id: "all",
                  kind: "button",
                },
              ],
          footer: off
            ? "No vision or embedding model is set for the gallery."
            : current.isError
              ? "Description status could not load."
              : "Captions feed search and filters; similarity feeds Similar.",
          id: "descriptions",
          title: "Descriptions",
        },
        {
          fields: [
            ...owners,
            {
              action: {
                destructive: true,
                disabled: failed.clear.isPending || !failed.current.data?.total,
                key: "delete-failed",
                onPress: () => void clearFailed(),
                title: "Delete Failed Items",
              },
              id: "delete-failed",
              kind: "button",
            },
          ],
          footer: failed.current.isError
            ? "Failed items could not load."
            : failed.current.data?.total
              ? undefined
              : "No account has failed items.",
          id: "failed-items",
          title: "Failed Items",
        },
      ]}
    />
  );
}
