import type { JSX } from "@solidjs/web";
import { ExternalLink, Play, RotateCw, Square, Trash2, X } from "lucide";
import { createEffect, For, Show } from "solid-js";

import type { LibraryTitledDownload } from "../../api/types.gen";
import { about, bytes } from "../../lib/format";
import { useDownload, useDownloads, useStopDownload } from "../../queries/library";
import { clearUpload, uploads, type Upload } from "../../queries/uploads";
import { Button } from "../../ui/button";
import { Group } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Progress } from "../../ui/progress";
import { toast } from "../../ui/toast";

export const FOLDERS: Record<string, string> = { loras: "LoRAs", models: "Models" };

/** A file as people read it: its name without the extension. */
export const fileTitle = (file: string) => file.replace(/\.[^.]+$/, "");
/** A download by its Library record's or source's name, else its file's. */
const titleOf = (d: LibraryTitledDownload) => d.title || fileTitle(d.name);

/** A download or upload: its name and state over a progress bar and a detail line, then its icon actions, as a job's row has. */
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
        <p class="truncate text-xs text-muted tabular-nums">{props.detail}</p>
      </div>
      {props.children}
    </div>
  );
}

const STATE: Record<string, string> = {
  cancelled: "Stopped",
  done: "Done",
  failed: "Failed",
  queued: "Waiting",
};

function DownloadRow(props: { download: LibraryTitledDownload }) {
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
      name={titleOf(d())}
      state={
        d().reconnecting
          ? "Reconnecting"
          : d().state === "downloading"
            ? `${pct()}%`
            : (STATE[d().state] ?? d().state)
      }
      tone={
        d().state === "failed"
          ? "danger"
          : d().state === "cancelled" || d().reconnecting
            ? "warning"
            : undefined
      }
      progress={
        d().state === "done" ? undefined : { value: pct(), label: `Downloading ${titleOf(d())}` }
      }
      detail={
        d().error ??
        [
          `${bytes(d().received)} of ${bytes(d().total ?? 0)}`,
          ...(d().state === "downloading" && d().rate
            ? [
                `${bytes(d().rate!)}/s`,
                ...(d().total ? [`${about((d().total! - d().received) / d().rate!)} Left`] : []),
              ]
            : []),
          FOLDERS[d().directory] ?? d().directory,
        ].join(" · ")
      }
    >
      <Show
        when={active()}
        fallback={
          <Show
            when={d().state === "done"}
            fallback={
              <>
                <Show when={d().page}>
                  <Button
                    as="a"
                    href={d().page}
                    target="_blank"
                    rel="noreferrer"
                    size="sm"
                    variant="ghost"
                    label="Open Source Page"
                  >
                    <Icon of={ExternalLink} />
                  </Button>
                </Show>
                <Button
                  size="sm"
                  variant="ghost"
                  label={d().state === "failed" ? "Retry" : "Resume"}
                  onClick={again}
                >
                  <Icon of={d().state === "failed" ? RotateCw : Play} />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  label={d().state === "failed" ? "Clear" : "Discard"}
                  onClick={() => stop.mutate(d().id)}
                >
                  <Icon of={d().state === "failed" ? X : Trash2} />
                </Button>
              </>
            }
          >
            <Button size="sm" variant="ghost" label="Clear" onClick={() => stop.mutate(d().id)}>
              <Icon of={X} />
            </Button>
          </Show>
        }
      >
        <Button size="sm" variant="ghost" label="Stop" onClick={() => stop.mutate(d().id)}>
          <Icon of={Square} class="fill-current" />
        </Button>
      </Show>
    </TransferRow>
  );
}

function UploadRow(props: { upload: Upload }) {
  const u = () => props.upload;
  return (
    <TransferRow
      name={fileTitle(u().name)}
      state={u().error ? "Failed" : `${u().sent}%`}
      tone={u().error ? "danger" : undefined}
      progress={
        u().error ? undefined : { value: u().sent, label: `Uploading ${fileTitle(u().name)}` }
      }
      detail={u().error ?? "Uploading"}
    >
      <Show
        when={u().error}
        fallback={
          <Button size="sm" variant="ghost" label="Stop" onClick={() => u().stop()}>
            <Icon of={Square} class="fill-current" />
          </Button>
        }
      >
        <Button size="sm" variant="ghost" label="Clear" onClick={() => clearUpload(u().id)}>
          <Icon of={X} />
        </Button>
      </Show>
    </TransferRow>
  );
}

/** Tells of a download seen running that finishes or fails, wherever the person is. It renders nothing. */
export function DownloadNotices(props: { downloads: LibraryTitledDownload[] }) {
  const retry = useDownload();
  const running = new Set<string>();
  createEffect(
    () => props.downloads,
    (list) => {
      for (const d of list) {
        if (d.state === "downloading") running.add(d.id);
        else if (running.delete(d.id)) {
          if (d.state === "done") toast.success(`${titleOf(d)} is ready`);
          if (d.state === "failed")
            toast.error(`${titleOf(d)} didn't download`, {
              action: {
                label: "Retry",
                onClick: () =>
                  retry.mutate({
                    url: d.url,
                    directory: d.directory,
                    name: d.name,
                    sha256: d.sha256,
                  }),
              },
            });
        }
      }
    },
  );
  return null;
}

/** Downloads onto Radiance's disks (administrators) and this browser's uploads, each a group while it has any. */
export function Transfers() {
  const downloads = useDownloads();
  return (
    <>
      <Show when={downloads.data?.downloads?.length}>
        <Group title="Downloads">
          <For each={downloads.data?.downloads} keyed={(d) => d.id}>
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
