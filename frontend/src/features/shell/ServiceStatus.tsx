import { ActionIcon, Divider, Text, UnstyledButton } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useLocation } from "react-router";
import { queries } from "studio-web";

import { plural } from "../../../shared/plural";
import { ChipPopup } from "../../ui/ChipPopup";
import { icons } from "../../ui/icons";
import { useIsAdmin } from "../auth/AccountGate";
import { ServiceHealthSummary, serviceSummary } from "../runtime/ServiceHealth";
import { QueueActions } from "./QueueActions";
import { queueEntries } from "./queueModel";
import { StatusQueue } from "./StatusQueue";

import classes from "./ServiceStatus.module.css";

/** The one header entry to work in progress and service health on every breakpoint. */
export function StatusAction() {
  const [opened, setOpened] = useState(false);
  const close = () => setOpened(false);
  const state = useQuery(queries.queue()).data;
  const jobs = useQuery(queries.queueJobs()).data ?? [];
  const services = useQuery(queries.services());
  const summary = serviceSummary(services);
  const held = state && (state.paused || state.held);
  // The header's count is the popup's: every row it lists.
  const count = queueEntries(jobs).length;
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
      actions={<QueueActions />}
      tooltip={tooltip}
      position="bottom-start"
      opened={opened}
      onOpenedChange={setOpened}
      target={trigger}
    >
      <div className={classes.panel}>
        <div className={classes.list}>
          <StatusQueue />
        </div>
        <Divider />
        {status}
      </div>
    </ChipPopup>
  );
}
