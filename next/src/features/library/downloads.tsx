import { For, Show } from "solid-js";
import type { AgentDownload } from "studio-web/types";

import { bytes } from "../../lib/format";
import { useDownload, useFiles, useStopDownload } from "../../queries/library";
import { Button } from "../../ui/button";
import { Progress } from "../../ui/progress";
import { Heading, Rows } from "./parts";

const STATE: Record<string, string> = { done: "Done", failed: "Failed", stopped: "Paused" };

/** Downloads and imports into these directories, above the section's list; nothing when there are none. */
export function Pending(props: { directories: string[] }) {
  const files = useFiles();
  const downloads = () =>
    (files.data?.downloads ?? []).filter((d) => props.directories.includes(d.directory));
  return (
    <Show when={downloads().length}>
      <Heading>Downloading / Importing</Heading>
      <Rows>
        <For each={downloads()}>{(d) => <DownloadRow download={d} />}</For>
      </Rows>
    </Show>
  );
}

export function DownloadRow(props: { download: AgentDownload }) {
  const stop = useStopDownload();
  const retry = useDownload();
  const d = () => props.download;
  const pct = () => Math.round((d().received / (d().total || 1)) * 100);
  const again = () => retry.mutate({ url: d().url, directory: d().directory, name: d().name });
  return (
    <div class="flex min-h-16 items-center gap-3 py-2">
      
      <div class="min-w-0 flex-1 space-y-1.5">
        <div class="flex justify-between gap-2 text-base md:text-sm">
          <span class="truncate">{d().name}</span>
          <span
            class={[
              "shrink-0 tabular-nums",
              d().state === "failed"
                ? "text-danger"
                : d().state === "stopped"
                  ? "text-warning"
                  : "text-muted",
            ]}
          >
            {d().state === "downloading" ? `${pct()}%` : (STATE[d().state] ?? d().state)}
          </span>
        </div>
        <Show when={d().state !== "done"}>
          <Progress value={pct()} label={`Downloading ${d().name}`} />
        </Show>
        <p class="truncate text-xs text-muted">
          {d().error ?? `${bytes(d().received)} of ${bytes(d().total ?? 0)} · ${d().directory}`}
        </p>
      </div>
      <Show
        when={d().state === "downloading"}
        fallback={
          <Show
            when={d().state === "done"}
            fallback={
              <>
                <Button size="sm" variant="secondary" onClick={again}>
                  {d().state === "failed" ? "Retry" : "Resume"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => stop.mutate(d().id)}>
                  {d().state === "failed" ? "Clear" : "Discard"}
                </Button>
              </>
            }
          >
            <Button size="sm" variant="ghost" onClick={() => stop.mutate(d().id)}>
              Clear
            </Button>
          </Show>
        }
      >
        <Button size="sm" variant="secondary" onClick={() => stop.mutate(d().id)}>
          Stop
        </Button>
      </Show>
    </div>
  );
}
