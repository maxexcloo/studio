import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";

import type { AgentDownload } from "../../api/types.gen";
import { bytes } from "../../lib/format";
import { useDownload, useFiles, useStopDownload } from "../../queries/library";
import { clearUpload, uploads, type Upload } from "../../queries/uploads";
import { Button } from "../../ui/button";
import { Group } from "../../ui/group";
import { Progress } from "../../ui/progress";

export const FOLDERS: Record<string, string> = { loras: "LoRAs", models: "Models" };

/** A download or upload: its name and state over a progress bar and a detail line, then its actions. */
function TransferRow(props: {
  name: string;
  state: string;
  tone?: "danger" | "warning";
  /** The share done, shown as a bar while there is one. */
  progress?: { value: number; label: string };
  detail: string;
  children: JSX.Element;
}) {
  return (
    <div class="flex min-h-row items-center gap-3 py-2">
      <div class="min-w-0 flex-1 space-y-1.5">
        <div class="flex justify-between gap-2 text-base md:text-sm">
          <span class="truncate">{props.name}</span>
          <span
            class={[
              "shrink-0 tabular-nums",
              props.tone === "danger"
                ? "text-danger"
                : props.tone === "warning"
                  ? "text-warning"
                  : "text-muted",
            ]}
          >
            {props.state}
          </span>
        </div>
        <Show when={props.progress}>{(p) => <Progress value={p().value} label={p().label} />}</Show>
        <p class="truncate text-xs text-muted">{props.detail}</p>
      </div>
      {props.children}
    </div>
  );
}

const STATE: Record<string, string> = {
  cancelled: "Stopped",
  done: "Done",
  failed: "Failed",
  queued: "Queued",
};

export function DownloadRow(props: { download: AgentDownload }) {
  const stop = useStopDownload();
  const retry = useDownload();
  const d = () => props.download;
  const pct = () => Math.round((d().received / (d().total || 1)) * 100);
  const active = () => d().state === "downloading" || d().state === "queued";
  // The checksum lets studio-agent pick a stopped download up where it left off.
  const again = () =>
    retry.mutate({ url: d().url, directory: d().directory, name: d().name, sha256: d().sha256 });
  return (
    <TransferRow
      name={d().name}
      state={d().state === "downloading" ? `${pct()}%` : (STATE[d().state] ?? d().state)}
      tone={d().state === "failed" ? "danger" : d().state === "cancelled" ? "warning" : undefined}
      progress={
        d().state === "done" ? undefined : { value: pct(), label: `Downloading ${d().name}` }
      }
      detail={
        d().error ??
        `${bytes(d().received)} of ${bytes(d().total ?? 0)} · ${FOLDERS[d().directory] ?? d().directory}`
      }
    >
      <Show
        when={active()}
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
    </TransferRow>
  );
}

function UploadRow(props: { upload: Upload }) {
  const u = () => props.upload;
  return (
    <TransferRow
      name={u().name}
      state={u().error ? "Failed" : `${u().sent}%`}
      tone={u().error ? "danger" : undefined}
      progress={u().error ? undefined : { value: u().sent, label: `Uploading ${u().name}` }}
      detail={u().error ?? "Uploading"}
    >
      <Show
        when={u().error}
        fallback={
          <Button size="sm" variant="secondary" onClick={() => u().stop()}>
            Stop
          </Button>
        }
      >
        <Button size="sm" variant="ghost" onClick={() => clearUpload(u().id)}>
          Clear
        </Button>
      </Show>
    </TransferRow>
  );
}

/** Downloads onto Radiance's disks (administrators) and this browser's uploads, each a group while it has any. */
export function Transfers() {
  const files = useFiles();
  return (
    <>
      <Show when={files.data?.downloads?.length}>
        <Group title="Downloads">
          <For each={files.data?.downloads} keyed={(d) => d.id}>
            {(d) => <DownloadRow download={d()} />}
          </For>
        </Group>
      </Show>
      <Show when={uploads().length}>
        <Group title="Uploads">
          <For each={uploads()} keyed={(u) => u.id}>
            {(u) => <UploadRow upload={u()} />}
          </For>
        </Group>
      </Show>
    </>
  );
}
