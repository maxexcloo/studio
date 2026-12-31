import { useQuery } from "@tanstack/solid-query";
import { ListOrdered } from "lucide";
import { createSignal, Errored, lazy, Loading, Show } from "solid-js";

import { Guard } from "../../app/pages/guard";
import { downloadsQuery, transferring } from "../../data/library/library-keys";
import { connection } from "../../queries/account/events";
import { isAdmin, useDeployment, useMe } from "../../queries/account/settings";
import { ready } from "../../queries/client/client";
import { gated } from "../../queries/client/gate";
import { usePreviews, useQueueJobs, useQueueState } from "../../queries/jobs/jobs";
import { uploads } from "../../queries/jobs/uploads";
import { useServices } from "../../queries/models/models";
import { Button, CountBadge } from "../../ui/buttons/button";
import { Popup } from "../../ui/layers/popup";
import { LoadingState } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { ProgressRing } from "../../ui/marks/progress";
import { setWantedJob, stale, summary, UNHEALTHY } from "./status";

const QueuePanel = lazy(() => import("./panel"));
const Actions = lazy(() => import("./panel").then((m) => ({ default: m.Actions })));
const GpuUseBadge = lazy(() => import("./panel").then((m) => ({ default: m.GpuUseBadge })));
const DownloadNotices = lazy(() =>
  import("./transfers").then((m) => ({ default: m.DownloadNotices })),
);
const Health = lazy(() => import("./health").then((m) => ({ default: m.Health })));
/** Reads Activity's parts ahead, so its first open mounts in the press rather than a task later. */
export const preloadActivity = () =>
  [QueuePanel, Actions, GpuUseBadge, Health].forEach((part) => void part.preload());

/** The Activity button: a ring of the progress around it, an orange dot while otherwise busy, a red count once something fails, and health when idle. */
function Glyph() {
  const me = useMe(),
    deployment = useDeployment(),
    jobs = useQueueJobs(),
    services = useServices(),
    transfers = useQuery(() =>
      gated(downloadsQuery(), isAdmin(me) && !!ready(deployment)?.agent, null),
    );
  const list = () => (jobs.data ?? []).filter((j) => !stale(j));
  const downloads = () => transfers.data?.downloads ?? [];
  const failed = () =>
    list().filter((j) => j.status === "failed").length +
    downloads().filter((d) => d.state === "failed").length +
    uploads().filter((u) => u.error).length;
  const active = () =>
    list().filter((j) => j.status !== "failed").length +
    downloads().filter(transferring).length +
    uploads().filter((u) => !u.error).length;
  // Work under way shows its progress on the button, seen moving from any page: the running generation first, else the share done of downloads.
  const running = () => list().find((j) => j.status === "running");
  // Its live preview takes the icon's place, as the picture forms.
  const previews = usePreviews(
    () => running()?.id ?? 0,
    () => !!running(),
  );
  const ring = () => {
    const job = running();
    if (job) return { value: Math.round(job.progress), label: "Generating" };
    let received = 0,
      total = 0;
    for (const d of downloads())
      if (d.state === "downloading" && d.total) {
        received += d.received;
        total += d.total;
      }
    return total
      ? {
          value: Math.round((received / total) * 100),
          label: downloads().some((d) => d.state === "downloading" && !d.from)
            ? "Downloading"
            : "Moving",
        }
      : undefined;
  };
  const [broken, setBroken] = createSignal("");
  const preview = () => {
    const src = previews()[0];
    return running() && src && src !== broken() ? src : undefined;
  };
  const unwell = () => !active() && (services.data ?? []).some((s) => UNHEALTHY.includes(s.state));
  return (
    <>
      <Show
        when={preview()}
        fallback={
          <Icon
            of={ListOrdered}
            class={["size-5", { "text-danger": unwell(), "opacity-50": connection() !== "live" }]}
          />
        }
      >
        {(src) => (
          // As with an icon, the button takes the press: one on a picture gone by its release is lost.
          <img
            src={src()}
            alt=""
            onError={(e) => setBroken(e.currentTarget.getAttribute("src") ?? "")}
            class="pointer-events-none size-6 rounded-full object-cover"
          />
        )}
      </Show>
      <Show when={downloads().length}>
        <DownloadNotices downloads={downloads()} />
      </Show>
      <Show when={ring()}>{(b) => <ProgressRing value={b().value} label={b().label} />}</Show>
      <Show
        when={failed()}
        fallback={
          <Show when={active() && !ring()}>
            <span
              aria-hidden="true"
              class="pointer-events-none absolute top-[calc(50%-0.75rem)] right-[calc(50%-0.75rem)] size-2 rounded-full bg-brand ring-2 ring-background"
            />
          </Show>
        }
      >
        {(n) => <CountBadge count={n()} danger />}
      </Show>
    </>
  );
}

/** Opens Activity as its header button does, with a job's row in view; already open, it stays. */
export function openActivity(job: number) {
  setWantedJob(job);
  let pressed = false;
  // The button may still be mounting and the rows fill in a few a frame, so this waits a bounded
  // number of frames for the job's.
  let frames = 300;
  const find = () => {
    const button = [...document.querySelectorAll<HTMLElement>("[data-activity]")]
      .filter(
        (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden",
      )
      .at(-1);
    if (!pressed && button) {
      pressed = true;
      if (button.getAttribute("aria-expanded") !== "true") button.click();
    }
    const row = document.querySelector(`[data-activity-job="${job}"]`);
    if (row) row.scrollIntoView({ block: "nearest" });
    else if (frames--) requestAnimationFrame(find);
  };
  find();
}

/** Activity, every piece of background work: generations, downloads and uploads. A popover on desktop and a sheet on phones. */
export function Activity(props: { class: string }) {
  const jobs = useQueueJobs(),
    state = useQueueState();
  // Status reads don't wait for data, so the tooltip never holds up the top bar.
  const list = () => (jobs.isSuccess ? (jobs.data ?? []) : []);
  const services = useServices();
  const unwell = () => services.isSuccess && services.data.some((s) => UNHEALTHY.includes(s.state));
  return (
    <Popup
      title="Activity"
      reopens
      actions={
        // On a phone it leaves the title and Close their room, so the row stays on one line.
        <div class="flex min-w-0 shrink-0 items-center gap-1 max-sm:max-w-[calc(100%-7.25rem)] max-[359px]:gap-0">
          <Loading fallback={null}>
            <Errored fallback={null}>
              <Actions />
            </Errored>
          </Loading>
          <Loading fallback={null}>
            <Errored fallback={null}>
              <GpuUseBadge />
            </Errored>
          </Loading>
        </div>
      }
      placement="bottom-end"
      class="w-112"
      tall
      trigger={(p) => (
        <Button
          {...p}
          variant="ghost"
          label="Activity"
          data-activity
          title={summary(state.isSuccess ? state.data : undefined, list(), unwell())}
          class={props.class}
        >
          <Errored fallback={<Icon of={ListOrdered} class="size-5" />}>
            <Loading fallback={<Icon of={ListOrdered} class="size-5" />}>
              <Glyph />
            </Loading>
          </Errored>
        </Button>
      )}
      footer={(close) => (
        <Loading fallback={null}>
          <Guard compact what="the services">
            <Health close={close} />
          </Guard>
        </Loading>
      )}
    >
      {(close) => (
        <Loading fallback={<LoadingState compact class="flex-1" label="Loading Activity" />}>
          <Guard what="Activity">
            <QueuePanel close={close} />
          </Guard>
        </Loading>
      )}
    </Popup>
  );
}
