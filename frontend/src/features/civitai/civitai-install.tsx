import { Download } from "lucide";
import { Show } from "solid-js";

import type { AgentDownload } from "../../api/types.gen";
import { useCivitaiInstall } from "../../queries/civitai";
import { ready } from "../../queries/client";
import { useFiles } from "../../queries/library";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";

/** Whether a download is a version's, started here or anywhere else: by its address on Civitai. */
const from = (version: number | undefined, d: AgentDownload) =>
  new RegExp(`/api/download/models/${version}(\\D|$)`).test(d.url);

/** What a version's download says of it on a tile while it is under way, by its percentage. */
export function useInstalling() {
  const files = useFiles();
  return (version: number | undefined) => {
    const d = ready(files)?.downloads?.find(
      (d) => from(version, d) && (d.state === "queued" || d.state === "downloading"),
    );
    return d && `Installing ${Math.round((d.received / (d.total || 1)) * 100)}%`;
  };
}

/** Where a version's download stands; `replaces` is the Library record its install updates. */
export function useInstall(version: () => number | undefined, replaces?: () => string | undefined) {
  const install = useCivitaiInstall();
  const files = useFiles();
  const download = () =>
    ready(files)?.downloads?.find(
      (d) => version() !== undefined && (d.id === install.data?.id || from(version(), d)),
    );
  return {
    download,
    running: () => install.isPending || download()?.state === "downloading",
    percent: () => Math.round(((download()?.received ?? 0) / (download()?.total || 1)) * 100),
    start: () => {
      const old = replaces?.();
      void install.mutate(old ? { id: version()!, replaces: old } : version()!).catch(() => {});
    },
  };
}

/** Installs a LoRA version into Radiance, its progress as its label. */
export function InstallButton(props: {
  version: number;
  size?: "sm" | "md";
  /** The label before it starts, naming what it installs or updates to. */
  label?: string;
  /** The Library record this version takes the place of. */
  replaces?: string;
}) {
  const install = useInstall(
    () => props.version,
    () => props.replaces,
  );
  const state = () => install.download()?.state;
  return (
    <Button
      size={props.size}
      variant={props.size === "sm" ? "secondary" : "primary"}
      class="shrink-0 tabular-nums"
      title={props.label}
      disabled={install.running() || state() === "done"}
      onClick={install.start}
    >
      <Show
        when={install.running()}
        fallback={
          <>
            <Icon of={Download} />
            <span class="min-w-0 truncate">
              {state() === "done"
                ? "Installed"
                : state() === "failed"
                  ? "Retry"
                  : (props.label ?? "Install")}
            </span>
          </>
        }
      >
        <Spinner />
        {install.percent()}%
      </Show>
    </Button>
  );
}

/** Installs every LoRA version given at one press, but for those already on their way. */
export function InstallMissing(props: { versions: number[] }) {
  const install = useCivitaiInstall();
  const files = useFiles();
  const idle = () =>
    props.versions.filter(
      (v) =>
        !ready(files)?.downloads?.some(
          (d) => from(v, d) && ["queued", "downloading", "done"].includes(d.state),
        ),
    );
  return (
    <Show when={idle().length}>
      <Button
        variant="secondary"
        class="mt-2 w-full"
        disabled={install.isPending}
        onClick={() => {
          for (const v of idle()) void install.mutate(v).catch(() => {});
        }}
      >
        <Icon of={Download} />
        Install Missing
      </Button>
    </Show>
  );
}
