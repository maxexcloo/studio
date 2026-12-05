// An account's gallery and what it made over the last 30 days, from every account's storage stats.
import { useOwners } from "@/data/accounts";
import { durationLabel, sizeLabel } from "@/data/units";
import type { FormSection } from "@/ui/types";

const plural = (count: number, noun: string) => `${count} ${count === 1 ? noun : `${noun}s`}`;

export function useStorage(account: number | undefined): FormSection | undefined {
  const owners = useOwners(account !== undefined);
  if (account === undefined) return undefined;
  const stats = owners.data?.find((owner) => owner.accountId === account);
  if (!stats)
    return owners.isError
      ? { fields: [], footer: "Storage could not load.", id: "storage", title: "Storage" }
      : undefined;
  const { recent } = stats;
  return {
    fields: [
      {
        description: `${plural(stats.images, "Image")} · ${plural(stats.videos, "Video")}`,
        id: "gallery",
        kind: "value",
        label: "Gallery",
        value: sizeLabel(stats.bytes),
      },
      {
        description: `${plural(recent.cloudJobs, "Cloud Run")} · ${durationLabel(recent.gpuMilliseconds)} of GPU Time`,
        id: "recent",
        kind: "value",
        label: "Last 30 Days",
        value: `${plural(recent.images, "Image")} · ${plural(recent.videos, "Video")}`,
      },
    ],
    footer: "Size counts Trash and originals, each file once.",
    id: "storage",
    title: "Storage & Usage",
  };
}
