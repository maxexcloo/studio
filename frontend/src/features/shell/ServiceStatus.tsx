import { ActionIcon, Divider, Text, UnstyledButton } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { Suspense, useState } from "react";
import { Link, useLocation } from "react-router";
import { queries, useStreamState } from "studio-web";

import { ChipPopup } from "../../ui/ChipPopup";
import { icons } from "../../ui/icons";
import { lazyLoaded } from "../../ui/lazyLoaded";
import { plural } from "../../ui/plural";
import { useIsAdmin } from "../auth/AccountGate";
import { ServiceHealthSummary, serviceSummary } from "../runtime/ServiceHealth";
import { queueEntries } from "./queueModel";

import classes from "./ServiceStatus.module.css";

// The queue's rows and controls load as the popup nears: a pointer or focus on its button.
const [QueueActions, preloadActions] = lazyLoaded(() =>
  import("./QueueActions").then((module) => module.QueueActions),
);
const [StatusQueue, preloadQueue] = lazyLoaded(() =>
  import("./StatusQueue").then((module) => module.StatusQueue),
);
function preloadPanel() {
  preloadActions();
  preloadQueue();
}

/** The one header entry to work in progress and service health on every breakpoint. */
export function StatusAction() {
  const [opened, setOpened] = useState(false);
  const close = () => setOpened(false);
  const state = useQuery(queries.queue()).data;
  const jobs = useQuery(queries.queueJobs()).data ?? [];
  const services = useQuery(queries.services());
  const summary = serviceSummary(services);
  // Lost events leave the queue and service states as they were; say so until they resume.
  const stream = useStreamState();
  const stale =
    stream.status === "offline"
      ? "Offline"
      : stream.status === "waiting" || (stream.status === "connecting" && stream.retrying)
        ? "Reconnecting…"
        : "";
  const held = state && (state.paused || state.held);
  // The header's count is the popup's: every row it lists.
  const count = queueEntries(jobs, state?.done).length;
  const failing = (state?.failed ?? 0) > 0;
  const tooltip =
    [
      held && "Queue Paused",
      state?.running && "Generating",
      state?.queued && `${state.queued} Pending`,
      failing && `${state!.failed} Failed`,
    ]
      .filter(Boolean)
      .join(" · ") || summary.label;
  const trigger = (
    <ActionIcon
      data-touch-target
      aria-label="Open Status"
      aria-description={tooltip}
      aria-haspopup="dialog"
      aria-expanded={opened}
      variant="transparent"
      color={failing ? "yellow" : count || held ? "gray" : summary.colour}
      className={count ? classes.counted : undefined}
      data-queue-count
      onFocus={preloadPanel}
      onPointerEnter={preloadPanel}
      onClick={() => setOpened(!opened)}
    >
      <icons.queue size={19} />
      {count > 0 && (
        <span aria-hidden className={classes.count} data-failing={failing || undefined}>
          {count}
        </span>
      )}
    </ActionIcon>
  );
  const admin = useIsAdmin();
  const location = useLocation();
  // Administrators manage the workers behind it; others only read it.
  const status = admin ? (
    <UnstyledButton
      component={Link}
      to="/settings#workers"
      state={{ backgroundLocation: location }}
      aria-label="Open Workers"
      className={classes.summary}
      onClick={close}
    >
      <ServiceHealthSummary />
    </UnstyledButton>
  ) : (
    <div className={classes.summary}>
      <ServiceHealthSummary />
    </div>
  );
  return (
    <ChipPopup
      title="Queue"
      detail={
        count > 0 && (
          <Text size="sm" c="dimmed">
            {plural(count, "Item")}
          </Text>
        )
      }
      actions={
        <Suspense fallback={null}>
          <QueueActions />
        </Suspense>
      }
      tooltip={tooltip}
      position="bottom-start"
      opened={opened}
      onOpenedChange={setOpened}
      target={trigger}
    >
      <div className={classes.panel}>
        <div className={classes.list}>
          <Suspense fallback={null}>
            <StatusQueue />
          </Suspense>
        </div>
        <Divider />
        {stale && (
          <Text size="sm" c="dimmed">
            {stale}
          </Text>
        )}
        {status}
      </div>
    </ChipPopup>
  );
}
