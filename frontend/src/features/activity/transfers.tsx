import { useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { ExternalLink, Play, RotateCw, Square, Trash2, X } from "lucide";
import { createEffect, For, Show } from "solid-js";

import type { LibraryTitledDownload } from "../../api/types.gen";
import { transferring } from "../../data/cache/library-keys";
import { about, bytes } from "../../lib/format";
import { desktop } from "../../lib/viewport";
import { useDownload, useDownloads, useMoveFile, useStopDownload } from "../../queries/library";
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

/** Where a finished download's record opens in Administration. */
const recordPath = (d: LibraryTitledDownload) =>
  d.directory === "models"
    ? `/administration/models?model=${encodeURIComponent(fileTitle(d.name))}`
    : `/administration/loras?lora=${encodeURIComponent(fileTitle(d.name))}`;

/** A download or upload: its name over a progress bar and a detail line, then its state and actions in line. */
function TransferRow(props: {
  name: string;
  /** Left out once done, which its actions say. */
  state?: string;
  tone?: "danger" | "warning";
  /** The share done, shown as a bar while there is one. */
  progress?: { value: number; label: string };
  detail: string;
  children: JSX.Element;
}) {
  return (
    <div class="flex min-h-row items-center gap-3 py-2">
      <div class="min-w-0 flex-1 space-y-1.5">
        <p class="truncate text-base md:text-sm">{props.name}</p>
        <Show when={props.progress}>{(p) => <Progress value={p().value} label={p().label} />}</Show>
        <p class="truncate text-xs text-muted tabular-nums">{props.detail}</p>
      </div>
      <Show when={props.state}>
        <span
          class={[
            "shrink-0 text-base tabular-nums md:text-sm",
            props.tone === "danger"
              ? "text-danger"
              : props.tone === "warning"
                ? "text-warning"
                : "text-muted",
          ]}
        >
          {props.state}
        </span>
      </Show>
      <div class="flex shrink-0 items-center gap-1">{props.children}</div>
    </div>
  );
}

const STATE: Record<string, string> = {
  checking: "Checking",
  copied: "Finishing",
  cancelled: "Stopped",
  failed: "Failed",
  queued: "Waiting",
};

/** Starts a download or a move again; a checksum lets studio-agent pick a stopped download up where it left off. */
function useAgain() {
  const download = useDownload();
  const move = useMoveFile();
  return (d: LibraryTitledDownload) =>
    void (
      d.from
        ? move.mutate({ name: d.name, from: d.from, to: d.modelDir! })
        : download.mutate({
            url: d.url,
            directory: d.directory,
            modelDir: d.modelDir,
            name: d.name,
            sha256: d.sha256,
          })
    ).catch(() => {});
}

function DownloadRow(props: { download: LibraryTitledDownload }) {
  const navigate = useNavigate();
  const stop = useStopDownload();
  const again = useAgain();
  const d = () => props.download;
  const done = () => d().state === "done";
  const pct = () => Math.round((d().received / (d().total || 1)) * 100);
  // Only a stopped download keeps what it had; a stopped move starts over.
  const resumes = () => d().state === "cancelled" && !d().from;
  return (
    <TransferRow
      name={titleOf(d())}
      state={
        d().reconnecting
          ? "Reconnecting"
          : d().state === "downloading"
            ? `${pct()}%`
            : done()
              ? undefined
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
        done()
          ? undefined
          : { value: pct(), label: `${d().from ? "Moving" : "Downloading"} ${titleOf(d())}` }
      }
      detail={
        d().error ??
        [
          done()
            ? bytes(d().total || d().received)
            : `${bytes(d().received)} of ${bytes(d().total ?? 0)}`,
          ...(d().state === "downloading" && d().rate
            ? [
                `${bytes(d().rate!)}/s`,
                ...(d().total ? [`${about((d().total! - d().received) / d().rate!)} Left`] : []),
              ]
            : []),
          d().from ? `To ${d().modelDir}` : (FOLDERS[d().directory] ?? d().directory),
        ].join(" · ")
      }
    >
      <Show
        when={transferring(d())}
        fallback={
          <Show
            when={done()}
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
                  label={resumes() ? "Resume" : "Retry"}
                  onClick={() => again(d())}
                >
                  <Icon of={resumes() ? Play : RotateCw} />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  label={resumes() ? "Discard" : "Clear"}
                  onClick={() => stop.mutate(d().id)}
                >
                  <Icon of={resumes() ? Trash2 : X} />
                </Button>
              </>
            }
          >
            <Show when={!d().from}>
              <Button size="sm" variant="secondary" onClick={() => navigate(recordPath(d()))}>
                Open
              </Button>
            </Show>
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

/** Tells of a download or move seen running that finishes or fails, wherever the person is. It renders nothing. */
export function DownloadNotices(props: { downloads: LibraryTitledDownload[] }) {
  const navigate = useNavigate();
  const again = useAgain();
  const running = new Set<string>();
  createEffect(
    () => props.downloads,
    (list) => {
      for (const d of list) {
        if (transferring(d)) running.add(d.id);
        else if (running.delete(d.id)) {
          if (d.state === "done")
            toast.success(d.from ? `${titleOf(d)} moved` : `${titleOf(d)} is ready`, {
              action: d.from
                ? undefined
                : { label: "Open", onClick: () => navigate(recordPath(d)) },
            });
          if (d.state === "failed")
            toast.error(`${titleOf(d)} didn't ${d.from ? "move" : "download"}`, {
              action: { label: "Retry", onClick: () => again(d) },
            });
        }
      }
    },
  );
  return null;
}

/** An Activity box's header button clearing its rows: in words on desktop, its icon on a phone. */
export const ClearButton = (props: { label: string; onClick: () => void }) => (
  <Button
    variant="ghost"
    size="sm"
    label={desktop() ? undefined : props.label}
    class={desktop() ? "gap-1.5 px-1.5 text-xs" : undefined}
    onClick={() => props.onClick()}
  >
    <Icon of={X} class={desktop() ? "size-3.5" : undefined} />
    {desktop() && props.label}
  </Button>
);

/** Clears the finished ones alone; their files stay. */
function ClearFinished(props: { of: LibraryTitledDownload[] }) {
  const stop = useStopDownload();
  const finished = () => props.of.filter((d) => d.state === "done");
  return (
    <Show when={finished().length}>
      <ClearButton
        label="Clear Finished"
        onClick={() => finished().forEach((d) => stop.mutate(d.id))}
      />
    </Show>
  );
}

/** Downloads onto Radiance's disks and moves between them (administrators) and this browser's uploads, each a group while it has any. */
export function Transfers() {
  const downloads = useDownloads();
  const listed = (moves: boolean) =>
    (downloads.data?.downloads ?? []).filter((d) => !!d.from === moves);
  return (
    <>
      <Show when={listed(false).length}>
        <Group title="Downloads" action={<ClearFinished of={listed(false)} />}>
          <For each={listed(false)} keyed={(d) => d.id}>
            {(d) => <DownloadRow download={d()} />}
          </For>
        </Group>
      </Show>
      <Show when={listed(true).length}>
        <Group title="Moves" action={<ClearFinished of={listed(true)} />}>
          <For each={listed(true)} keyed={(d) => d.id}>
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
