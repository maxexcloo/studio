import { useState } from "react";

import { Button, FormGroup, FormRow, IconButton, Menu, Sheet, Stack, State, Switch } from "@/kit";

import {
  cancel,
  cancelWaiting,
  clearFailed,
  moveToFront,
  retry,
  type Run,
  setPaused,
  useJobs,
} from "./jobs";

/**
 * The queue's summary where the work appears (a quiet pill in the top bar) and its full
 * controls one step away in a sheet: pause, reorder, cancel, retry and clear.
 */
export function Queue() {
  const { entries, jobs, paused, queue } = useJobs();
  const [open, setOpen] = useState(false);
  const all = Object.values(jobs);
  const running = all.filter((job) => job.status === "running");
  const failed = all.filter((job) => job.status === "failed");
  const upscales = all.filter((job) => job.upscale);
  const prompt = (runId: string) =>
    entries.find((entry): entry is Run => entry.id === runId)?.prompt ?? "Untitled";
  const label = paused
    ? "Paused"
    : running.length + queue.length > 0
      ? `${running.length + queue.length} in Progress`
      : failed.length > 0
        ? `${failed.length} Failed`
        : "Queue";

  return (
    <>
      <Button icon={paused ? "pause" : undefined} onPress={() => setOpen(true)} variant="plain">
        {label}
      </Button>
      <Sheet detents={[0.6, 1]} isOpen={open} onOpenChange={setOpen} title="Queue">
        <Stack gap={6}>
          <FormGroup
            footer={
              paused ? "Nothing new starts until you resume; running work finishes." : undefined
            }
          >
            <Switch isSelected={paused} label="Pause All" onChange={setPaused} />
          </FormGroup>
          {running.length + queue.length + failed.length === 0 && (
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
                  detail={`${Math.round(job.progress * 100)}% · ${job.item.kind}`}
                  key={job.id}
                  label={prompt(job.runId)}
                >
                  <IconButton icon="close" label="Cancel" onPress={() => cancel(job.id)} />
                </FormRow>
              ))}
            </FormGroup>
          )}
          {queue.length > 0 && (
            <FormGroup title="Waiting">
              {queue.map((id, index) => (
                <FormRow detail={`${index + 1} in line`} key={id} label={prompt(jobs[id]!.runId)}>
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
                    onAction={(action) => (action === "front" ? moveToFront(id) : cancel(id))}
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
                <FormRow detail={job.error} key={job.id} label={prompt(job.runId)}>
                  <Button onPress={() => retry(job.id)} variant="plain">
                    Retry
                  </Button>
                </FormRow>
              ))}
            </FormGroup>
          )}
          {upscales.length > 0 && (
            <FormGroup
              footer="Upscales start once Radiance supports them; nothing is lost meanwhile."
              title="Upscales"
            >
              {upscales.map((job) => (
                <FormRow
                  detail="Waiting for Radiance upscales"
                  key={job.id}
                  label={job.item.title}
                />
              ))}
            </FormGroup>
          )}
          <Stack direction="row" gap={2} wrap>
            <Button isDisabled={queue.length === 0} onPress={cancelWaiting} variant="danger">
              Cancel Waiting
            </Button>
            <Button isDisabled={failed.length === 0} onPress={clearFailed}>
              Clear Failed
            </Button>
          </Stack>
        </Stack>
      </Sheet>
    </>
  );
}
