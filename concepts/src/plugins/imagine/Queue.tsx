import { useState } from "react";

import { Button, FormGroup, FormRow, IconButton, Menu, Sheet, Stack, State, Switch } from "@/kit";
import { cancelJob, moveJobToFront, pauseJobs, retryJob, useQueue } from "@/media/jobs";

import { findResult } from "./results";
import { useSession } from "./session";

import styles from "./feed.module.css";

/**
 * The queue's summary where the work appears (a quiet pill in the top bar) and its full
 * controls one step away in a sheet: pause, reorder, cancel, retry and clear.
 */
export function Queue() {
  const { jobs, line, paused } = useQueue();
  const { upscales } = useSession();
  const [open, setOpen] = useState(false);
  const running = jobs.filter((job) => job.status === "running" || job.status === "waiting");
  const failed = jobs.filter((job) => job.status === "failed");
  const prompt = (id: string) => jobs.find((job) => job.id === id)?.prompt ?? "Untitled";
  const label = paused
    ? "Paused"
    : running.length + line.length > 0
      ? `${running.length + line.length} in Progress`
      : failed.length > 0
        ? `${failed.length} Failed`
        : "Queue";

  return (
    <>
      <span className={styles.summary}>
        <Button
          icon={paused ? "pause" : undefined}
          onPress={() => setOpen(true)}
          variant="plain"
          wide
        >
          {label}
        </Button>
      </span>
      <Sheet detents={[0.6, 1]} isOpen={open} onOpenChange={setOpen} title="Queue">
        <Stack gap={6}>
          <FormGroup
            footer={
              paused ? "Nothing new starts until you resume; running work finishes." : undefined
            }
          >
            <Switch isSelected={paused} label="Pause All" onChange={pauseJobs} />
          </FormGroup>
          {running.length + line.length + failed.length === 0 && (
            <State
              description="New work appears here and where it will land in the feed."
              kind="empty"
              title="Nothing Queued"
              variant="inline"
            />
          )}
          {running.length > 0 && (
            <FormGroup title="Running">
              {running.map((job) => (
                <FormRow
                  detail={`${Math.round(job.progress * 100)}% · ${job.kind}`}
                  key={job.id}
                  label={job.prompt}
                >
                  <IconButton icon="close" label="Cancel" onPress={() => cancelJob(job.id)} />
                </FormRow>
              ))}
            </FormGroup>
          )}
          {line.length > 0 && (
            <FormGroup title="Waiting">
              {line.map((id, index) => (
                <FormRow detail={`${index + 1} in line`} key={id} label={prompt(id)}>
                  <Menu
                    actions={[
                      { icon: "send", id: "front", label: "Move to Front" },
                      {
                        destructive: true,
                        icon: "close",
                        id: "cancel",
                        label: "Cancel",
                        section: true,
                      },
                    ]}
                    onAction={(action) => (action === "front" ? moveJobToFront(id) : cancelJob(id))}
                  >
                    <IconButton icon="more" label="Job Actions" />
                  </Menu>
                </FormRow>
              ))}
            </FormGroup>
          )}
          {failed.length > 0 && (
            <FormGroup title="Failed">
              {failed.map((job) => (
                <FormRow detail={job.error} key={job.id} label={job.prompt}>
                  <Button onPress={() => retryJob(job.id)} variant="plain">
                    Retry
                  </Button>
                </FormRow>
              ))}
            </FormGroup>
          )}
          {upscales.size > 0 && (
            <FormGroup
              footer="Upscales start once Radiance supports them; nothing is lost meanwhile."
              title="Upscales"
            >
              {[...upscales].map((key) => (
                <FormRow
                  detail="Waiting for Radiance upscales"
                  key={key}
                  label={findResult(jobs, key)?.item?.title ?? "Removed"}
                />
              ))}
            </FormGroup>
          )}
          <Stack direction="row" gap={2} wrap>
            <Button
              isDisabled={line.length === 0}
              onPress={() => line.forEach(cancelJob)}
              variant="danger"
            >
              Cancel Waiting
            </Button>
            <Button
              isDisabled={failed.length === 0}
              onPress={() => failed.forEach((job) => cancelJob(job.id))}
            >
              Clear Failed
            </Button>
          </Stack>
        </Stack>
      </Sheet>
    </>
  );
}
