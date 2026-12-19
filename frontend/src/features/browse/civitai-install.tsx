import { Download } from "lucide";
import { Show } from "solid-js";

import type { AgentDownload } from "../../api/types.gen";
import { useCivitaiInstall } from "../../queries/browse";
import { ready } from "../../queries/client";
import { useFiles } from "../../queries/library";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";

/** Where a version's download stands, started here or anywhere else: by its address on Civitai. */
export function useInstall(version: () => number | undefined) {
  const install = useCivitaiInstall();
  const files = useFiles();
  const from = (d: AgentDownload) =>
    new RegExp(`/api/download/models/${version()}(\\D|$)`).test(d.url);
  const download = () =>
    ready(files)?.downloads?.find(
      (d) => version() !== undefined && (d.id === install.data?.id || from(d)),
    );
  return {
    download,
    running: () => install.isPending || download()?.state === "downloading",
    percent: () => Math.round(((download()?.received ?? 0) / (download()?.total || 1)) * 100),
    start: () => void install.mutate(version()!).catch(() => {}),
  };
}

/** Installs a LoRA version into Radiance, its progress as its label. */
export function InstallButton(props: {
  version: number;
  size?: "sm" | "md";
  /** The label before it starts, such as Update over an older version. */
  label?: string;
}) {
  const install = useInstall(() => props.version);
  const state = () => install.download()?.state;
  return (
    <Button
      size={props.size}
      variant={props.size === "sm" ? "secondary" : "primary"}
      class="shrink-0 tabular-nums"
      disabled={install.running() || state() === "done"}
      onClick={install.start}
    >
      <Show
        when={install.running()}
        fallback={
          <>
            <Icon of={Download} />
            {state() === "done"
              ? "Installed"
              : state() === "failed"
                ? "Retry"
                : (props.label ?? "Install")}
          </>
        }
      >
        <Spinner />
        {install.percent()}%
      </Show>
    </Button>
  );
}
