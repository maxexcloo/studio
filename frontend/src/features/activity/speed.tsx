import { Gauge } from "lucide";

import type { StoreJob } from "../../api/types.gen";
import { useSetSpeed } from "../../queries/jobs/jobs";
import { useModels } from "../../queries/models/models";
import { Icon } from "../../ui/marks/icon";
import type { MenuItem } from "../../ui/menus/menu";
import { choice } from "../../ui/menus/menu-items";
import { SPEEDS } from "../composer/settings/speeds";

/** How a running or waiting local job shares GPUs, when its model can run both ways. */
export function speedLabel(job: StoreJob, twoWays: boolean): string | undefined {
  if (job.status !== "running" && job.status !== "queued") return undefined;
  if (job.provider === "cloud") return undefined;
  if (job.speed === "full-speed") return "Full Speed";
  if (job.speed === "side-by-side" || job.sideBySide) return "Side by Side";
  return twoWays ? "Full Speed" : undefined;
}

/** Speed for a run's waiting images, where their model runs both ways; none otherwise. */
export function useSpeedItem() {
  const models = useModels(),
    set = useSetSpeed();
  const twoWays = (job?: StoreJob) => !!models.data?.find((m) => m.id === job?.model)?.twoWays;
  const item = (job: StoreJob) =>
    choice("Speed", <Icon of={Gauge} />, SPEEDS, job.speed ?? "", (speed) =>
      set.mutate({ group: job.groupId, speed: speed || "automatic" }),
    );
  return (jobs: StoreJob[]): MenuItem[] => {
    const job = jobs.find((j) => j.status === "queued" && j.kind === "image");
    return job && twoWays(job) ? [item(job)] : [];
  };
}
