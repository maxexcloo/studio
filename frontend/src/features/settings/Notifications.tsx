import { Menu, Stack, Switch, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api, keys, queries, useDisablePush, useEnablePush, usePushStatus } from "studio-web";
import type { StorePushDevice, StorePushPreferences } from "studio-web/types";

import { iconSizes } from "../../theme";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { DataTable } from "../../ui/DataTable";
import { formatDate } from "../../ui/dates";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { TableRecord } from "../../ui/TableRecord";
import { usePlugin } from "../auth/AccountGate";
import { useSave } from "./useSave";

const kinds: { key: keyof StorePushPreferences; label: string; dream?: boolean }[] = [
  { key: "jobDone", label: "Generation Finished" },
  { key: "jobFailed", label: "Generation Failed" },
  { key: "dreamPaused", label: "Dream Paused", dream: true },
  { key: "dreamQuota", label: "Dream Quota Reached", dream: true },
];

const pushNotes = {
  denied: "Notifications are blocked for Studio in this browser's settings.",
  install: "Add Studio to the Home Screen to get notifications on this device.",
  unsupported: "This browser can't receive Studio notifications.",
};

/** How this browser names itself in the device list, such as "Safari on iPhone". */
function deviceLabel() {
  const agent = navigator.userAgent;
  const device =
    ["iPhone", "iPad", "Android", "Mac", "Windows", "Linux"].find((name) =>
      agent.includes(name === "Mac" ? "Macintosh" : name),
    ) ?? "This Device";
  const browser =
    ["Edg", "Firefox", "Chrome", "Safari"].find((name) => agent.includes(name)) ?? "Browser";
  return `${browser === "Edg" ? "Edge" : browser} on ${device}`;
}

type DeviceList = { devices: StorePushDevice[] | null };

/**
 * Settings › Notifications: this browser's Web Push and the other devices Studio notifies, then
 * which events they hear about.
 */
export function Notifications() {
  const dream = usePlugin("dream");
  const status = usePushStatus().data;
  const enable = useEnablePush();
  const disable = useDisablePush();
  const preferences = useQuery(queries.notifications()).data;
  const save = useSave<StorePushPreferences, StorePushPreferences>({
    queryKey: keys.notifications,
    run: (body) => api.request("PUT /api/settings/notifications", { body }),
    apply: (_, next) => next,
  });
  const pushing = status === "on" || status === "off";
  const devices = useQuery(queries.pushDevices()).data;
  // The events choose what devices are told, so they wait for one.
  const deviceless = devices !== undefined && !devices.devices?.length;
  const reason = useId();
  return (
    <Stack gap="lg">
      {/* Groups run A–Z. */}
      <SettingGroup title="Devices">
        <SettingRow
          label="This Browser"
          description={
            pushing
              ? "Studio notifies this browser while Studio isn't open."
              : status && pushNotes[status]
          }
        >
          {pushing && (
            <Switch
              aria-label="Notify This Browser"
              checked={status === "on"}
              disabled={enable.isPending || disable.isPending}
              onChange={(event) =>
                event.currentTarget.checked ? enable.mutate(deviceLabel()) : disable.mutate()
              }
            />
          )}
        </SettingRow>
        <Devices />
      </SettingGroup>
      {preferences && (
        <SettingGroup title="Events">
          {deviceless && (
            <Text id={reason} size="xs" c="dimmed">
              These apply once a device gets notifications.
            </Text>
          )}
          {kinds
            .filter((kind) => dream || !kind.dream)
            .map(({ key, label }) => (
              <SettingRow key={key} label={label}>
                <Switch
                  aria-label={label}
                  aria-describedby={deviceless ? reason : undefined}
                  disabled={deviceless}
                  checked={preferences[key]}
                  onChange={(event) =>
                    save.mutate({ ...preferences, [key]: event.currentTarget.checked })
                  }
                />
              </SettingRow>
            ))}
        </SettingGroup>
      )}
    </Stack>
  );
}

/** Every browser Studio notifies, each removable. */
function Devices() {
  const devices = useQuery(queries.pushDevices());
  const [removing, setRemoving] = useState<StorePushDevice | null>(null);
  const remove = useSave<DeviceList, StorePushDevice>({
    queryKey: keys.pushDevices,
    run: ({ id }) => api.request("DELETE /api/push/subscriptions/{id}", { params: { id } }),
    apply: (data, { id }) => ({
      ...data,
      devices: data.devices?.filter((d) => d.id !== id) ?? null,
    }),
  });
  return (
    <>
      <DataTable
        label="Notification Devices"
        preview
        compact
        rows={devices.data?.devices ?? []}
        rowKey={(device) => device.id}
        rowName={(device) => device.label}
        loading={devices.isPending && "Loading Notification Devices"}
        empty={<EmptyState inline>No devices get notifications.</EmptyState>}
        initialSort={{ key: "device", descending: false }}
        columns={[
          {
            key: "device",
            header: "Device",
            main: true,
            sortValue: (device) => device.label,
            cell: (device) => (
              <TableRecord
                name={device.label}
                detail={`Web Push · Since ${formatDate(device.subscribedAt)}`}
              />
            ),
          },
        ]}
        rowActions={(device) => (
          <Menu.Item
            color="red"
            leftSection={<icons.delete size={iconSizes.md} />}
            onClick={() => setRemoving(device)}
          >
            Remove
          </Menu.Item>
        )}
      />
      <ConfirmDialog
        opened={!!removing}
        title="Remove Device"
        action="Remove"
        pending={remove.isPending}
        onConfirm={() =>
          removing && remove.mutate(removing, { onSuccess: () => setRemoving(null) })
        }
        onClose={() => setRemoving(null)}
      >
        {removing?.label} stops getting notifications.
      </ConfirmDialog>
    </>
  );
}
