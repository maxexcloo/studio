import { Gauge } from "lucide";

import type { StoreJob } from "../../api/types.gen";
import { SPEEDS } from "../../lib/speed";
import { useSetSpeed } from "../../queries/jobs";
import { useModels } from "../../queries/models";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { choice } from "../../ui/menu-items";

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
