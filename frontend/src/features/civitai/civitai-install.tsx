import { Download } from "lucide";
import { Show } from "solid-js";

import type { AgentDownload } from "../../api/types.gen";
import { ready } from "../../queries/client/client";
import { useFiles } from "../../queries/library/library";
import { Button } from "../../ui/buttons/button";
import { Icon } from "../../ui/marks/icon";
import { useCivitaiInstall } from "./queries";

/** Whether a download is a version's, started here or anywhere else: by its address on Civitai. */
const from = (version: number | undefined, d: AgentDownload) =>
  new RegExp(`/api/download/models/${version}(\\D|$)`).test(d.url);

const pct = (d?: AgentDownload) =>
  d?.total ? Math.min(100, Math.round(((d.received ?? 0) / d.total) * 100)) : 0;

/** What a version's download says of it on a tile while it is under way, by its percentage. */
export function useInstalling() {
  const files = useFiles();
  return (version: number | undefined) => {
    const d = ready(files)?.downloads?.find(
      (d) => from(version, d) && (d.state === "queued" || d.state === "downloading"),
    );
    if (!d) return undefined;
    return d.state === "queued" || !d.total ? "Installing…" : `Installing ${pct(d)}%`;
  };
}

/** Where a version's download stands; `replaces` is the Library record its install updates. */
export function useInstall(version: () => number | undefined, replaces?: () => string | undefined) {
  const install = useCivitaiInstall();
  const files = useFiles();
  const startedVersion = () => {
    const v = install.variables;
    return typeof v === "number" ? v : v?.id;
  };
  const forThis = () => version() !== undefined && startedVersion() === version();
  const download = () =>
    ready(files)?.downloads?.find(
      (d) =>
        version() !== undefined && ((forThis() && d.id === install.data?.id) || from(version(), d)),
    );
  return {
    download,
    running: () => {
      const state = download()?.state;
      return (install.isPending && forThis()) || state === "queued" || state === "downloading";
    },
    percent: () => pct(download()),
    start: () => {
      const old = replaces?.();
      void install.mutate(old ? { id: version()!, replaces: old } : version()!).catch(() => {});
    },
  };
}

/** Inline Install button for one LoRA version inside a resource list, with live progress. */
export function InlineInstall(props: { version: number }) {
  const install = useInstall(() => props.version);
  return (
    <Show
      when={!install.running()}
      fallback={
        <span class="text-xs text-muted tabular-nums">
          {install.percent() ? `Installing ${install.percent()}%` : "Installing…"}
        </span>
      }
    >
      <Button size="sm" variant="secondary" class="h-6 px-2 text-xs" onClick={install.start}>
        <Icon of={Download} class="size-3.5" />
        Install
      </Button>
    </Show>
  );
}

/** Installs every LoRA version given at one press, showing progress while any are under way. */
export function InstallMissing(props: { versions: number[] }) {
  const install = useCivitaiInstall();
  const files = useFiles();
  const matching = () =>
    props.versions.map((v) => ({
      v,
      d: ready(files)?.downloads?.find(
        (d) => from(v, d) && ["queued", "downloading", "done"].includes(d.state),
      ),
    }));
  const idle = () =>
    matching()
      .filter((x) => !x.d)
      .map((x) => x.v);
  const active = () =>
    matching().filter((x) => x.d && (x.d.state === "queued" || x.d.state === "downloading"));
  return (
    <>
      <Show when={idle().length}>
        <Button
          variant="secondary"
          class="mt-2 w-full"
          pending={install.isPending}
          onClick={() => {
            for (const v of idle()) void install.mutate(v).catch(() => {});
          }}
        >
          <Icon of={Download} />
          {idle().length === 1 ? "Install Missing LoRA" : `Install ${idle().length} Missing LoRAs`}
        </Button>
      </Show>
      <Show when={!idle().length && active().length}>
        <p class="mt-2 text-xs text-muted tabular-nums">
          {active().length === 1
            ? active()[0]!.d!.total
              ? `Installing LoRA (${pct(active()[0]!.d)}%)…`
              : "Installing LoRA…"
            : `Installing ${active().length} LoRAs…`}
        </p>
      </Show>
    </>
  );
}
