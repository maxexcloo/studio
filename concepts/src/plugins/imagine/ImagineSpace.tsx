import { useEffect, useState } from "react";

import { Composer } from "@/core";
import { ACTIONS, BottomBar, Button, Stage, Surface, toast, TopBar } from "@/kit";
import { retryJob, submitJob, useJobs } from "@/media/jobs";

import { Queue } from "./Queue";
import { type Finished, finished, resultsOf } from "./results";
import { useFocusRequest } from "./session";

/**
 * Placeholder space: every finished result, newest first, stepping vertically. Sent work shows
 * in the queue at once and comes to the front when it finishes; a failure offers Retry.
 */
export default function ImagineSpace() {
  const jobs = useJobs();
  const done = jobs
    .flatMap(resultsOf)
    .filter((result): result is Finished => finished(result) && !result.job.draft);
  const [current, setCurrent] = useState(done[0]?.key);
  const [sent, setSent] = useState<string>();
  useFocusRequest(setCurrent);

  const job = jobs.find((candidate) => candidate.id === sent);
  if (job?.status === "done") {
    setSent(undefined);
    setCurrent(`${job.id}/0`);
  }
  const error = job?.status === "failed" ? job.error : undefined;
  useEffect(() => {
    if (!error || !sent) return;
    return toast({
      action: { label: ACTIONS.retry.label, onAction: () => retryJob(sent) },
      description: error,
      kind: "failed",
      title: "That run failed",
    });
  }, [error, sent]);

  const index = Math.max(
    0,
    done.findIndex((result) => result.key === current),
  );

  return (
    <Surface
      bottom={
        <BottomBar tone="media">
          <Composer
            label="Prompt"
            onSubmit={(prompt) => setSent(submitJob(prompt, { aspect: "square" }))}
            options={
              <>
                <Button>Image</Button>
                <Button>Square</Button>
                <Button>4 Variations</Button>
              </>
            }
            placeholder="Describe what to make"
          />
        </BottomBar>
      }
      edgeToEdge
      label="Imagine"
      top={<TopBar actions={<Queue />} title={done[index]?.item.title ?? "Imagine"} tone="media" />}
    >
      <Stage
        axis="y"
        index={index}
        items={done.map(({ item, key }) => ({ ...item, id: key }))}
        label="Results"
        onIndexChange={(next) => setCurrent(done[next]?.key)}
      />
    </Surface>
  );
}
