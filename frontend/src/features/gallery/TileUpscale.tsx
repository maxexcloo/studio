import { Button, Paper, Stack, Text } from "@mantine/core";
import { useCancelJob } from "studio-web";
import type { StoreJob } from "studio-web/types";

import { icons } from "../../ui/icons";
import { JobProgressBar } from "../shell/QueueParts";

import classes from "./MediaTile.module.css";

const phases: Record<string, string> = {
  cancelling: "Stopping Upscale",
  queued: "Upscale Queued",
  running: "Upscaling",
};

/** An image's upscale while it is queued or running, in place of its caption: progress and Stop. */
export function TileUpscale({ job, title }: { job: StoreJob; title: string }) {
  const cancel = useCancelJob();
  const percent = job.status === "running" && job.progress > 0 ? ` · ${job.progress}%` : "";
  return (
    <>
      <div className={classes.progress}>
        <JobProgressBar job={job} />
      </div>
      <div className={classes.statusAction}>
        <Stack align="center" gap={4} miw={0} px="xs">
          <Paper className={classes.upscaleStatus} px="xs" py={4} withBorder>
            <Text size="xs" lineClamp={1}>
              {(phases[job.status] ?? "Upscaling") + percent}
            </Text>
          </Paper>
          <Button
            size="compact-sm"
            variant="default"
            radius="xl"
            leftSection={<icons.stop size={14} />}
            aria-label={`Stop Upscale of ${title}`}
            disabled={job.status === "cancelling" || cancel.isPending}
            onClick={() => cancel.mutate(job.id)}
          >
            Stop Upscale
          </Button>
        </Stack>
      </div>
    </>
  );
}
