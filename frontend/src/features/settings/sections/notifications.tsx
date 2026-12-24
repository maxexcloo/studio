import { createSignal, For, Show } from "solid-js";

import type { PushPreferences } from "../../../api/types.gen";
import { deviceName } from "../../../lib/device";
import { dayLabel } from "../../../lib/format";
import { sortedBy } from "../../../lib/sort";
import { deviceId, type PushStatus } from "../../../pwa/push";
import {
  useDevices,
  useDisablePush,
  useEnablePush,
  useNotifications,
  usePushStatus,
  useRemoveDevice,
  useSaveNotifications,
} from "../../../queries/account";
import { hasPlugin, useMe } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import { SwitchRow } from "../../../ui/switch";

const EVENTS: {
  key: keyof PushPreferences;
  label: string;
  hint: string;
  plugin?: string;
}[] = [
  {
    key: "chatReply",
    plugin: "chat",
    label: "Chat Reply Ready",
    hint: "When a chat reply finishes while Studio is in the background.",
  },
  {
    key: "dreamQuota",
    plugin: "dream",
    label: "Dream Limit Reached",
    hint: "When Dream reaches today's limit.",
  },
  {
    key: "dreamPaused",
    plugin: "dream",
    label: "Dream Paused",
    hint: "When Dream waits for your review.",
  },
  {
    key: "jobFailed",
    label: "Failed",
    hint: "When a generation fails after its retries, or a model pauses.",
  },
  {
    key: "jobDone",
    label: "Finished",
    hint: "When a generation finishes while Studio is in the background.",
  },
];

const HINTS: Partial<Record<PushStatus, string>> = {
  denied: "Notifications are blocked for Studio in this browser's settings.",
  install:
    "On iPhone and iPad, notifications need Studio installed: Share, then Add to Home Screen.",
  unsupported: "This browser can't show notifications from Studio.",
};

/** Notifications: which devices get Web Push, and for which events. */
export default function Notifications() {
  const me = useMe();
  const prefs = useNotifications();
  const save = useSaveNotifications();
  const devices = useDevices();
  const status = usePushStatus();
  const enable = useEnablePush();
  const disable = useDisablePush();
  const remove = useRemoveDevice();
  const [removing, setRemoving] = createSignal<{ id: string; label: string }>();
  const available = () => status.data === "on" || status.data === "off";
  return (
    <>
      <Group title="Devices" hint={HINTS[status.data!]}>
        <SwitchRow
          label={deviceName()}
          hint="This browser"
          checked={status.data === "on"}
          disabled={!available() || enable.isPending || disable.isPending}
          onChange={(on) => (on ? enable.mutate(deviceName()) : disable.mutate())}
        />
        <For
          each={sortedBy(
            devices.data?.filter((d) => d.id !== deviceId()),
            (d) => d.label,
          )}
        >
          {(d) => (
            <Row label={d.label} hint={`Since ${dayLabel(d.subscribedAt)}`}>
              <Button size="sm" variant="secondary" onClick={() => setRemoving(d)}>
                Remove
              </Button>
            </Row>
          )}
        </For>
      </Group>
      <Show when={prefs.data}>
        {(p) => (
          <Group title="Events">
            <For each={EVENTS.filter((e) => !e.plugin || hasPlugin(me, e.plugin))}>
              {(e) => (
                <SwitchRow
                  label={e.label}
                  hint={e.hint}
                  checked={p()[e.key]}
                  onChange={(on) => save.mutate({ [e.key]: on })}
                  onDefault={
                    p()[e.key] !== p().defaults[e.key]
                      ? () => save.mutate({ [e.key]: p().defaults[e.key] })
                      : undefined
                  }
                />
              )}
            </For>
          </Group>
        )}
      </Show>
      <Confirm
        open={!!removing()}
        onOpenChange={(open) => !open && setRemoving(undefined)}
        title="Remove Device"
        action="Remove"
        danger
        onConfirm={() => remove.mutate(removing()!.id)}
      >
        {removing()?.label} stops getting notifications.
      </Confirm>
    </>
  );
}
