// Settings pages: the account, notifications, devices and sessions, preferences and About.
import { createElement, lazy } from "react";
import { useDisablePush, useEnablePush, usePushStatus, useSignOut } from "studio-web";
import type { StoreGalleryWork, StorePushPreferences } from "studio-web/types";

import { deviceLabel } from "@/data/device";
import {
  dateLabel,
  useDevices,
  useMe,
  useNotificationKinds,
  usePreferences,
  useSessions,
} from "@/data/settings";
import { confirm } from "@/ui/feedback";
import type { Field, FormSection } from "@/ui/types";

import { useAdminPages } from "./adminPages";
// Shares Dream's data with the deck in the pushed chunk, so it loads with it.
import DreamSettings from "./dream/DreamSettings";
import type { Page } from "./pages";
import { useQueuePage } from "./queuePage";
import { shortcutsPages } from "./shortcutsPage";
import { tastePages } from "./tastePages";

// Each loads when its page first opens.
const CloudPage = lazy(() => import("./plugins/CloudPage"));
const McpPage = lazy(() => import("./McpPage"));

const WORK: { label: string; value: StoreGalleryWork }[] = [
  { label: "None", value: "none" },
  { label: "Running", value: "running" },
  { label: "Running & Queued", value: "queued" },
];

const PUSH_NOTES = {
  denied: "Notifications are blocked for Studio in this device's settings.",
  install: "Add Studio to the Home Screen to get notifications on this iPhone.",
  unsupported: "This device cannot receive Studio notifications.",
} as const;

const KINDS: [keyof StorePushPreferences, string][] = [
  ["jobDone", "Generation Finished"],
  ["jobFailed", "Generation Failed"],
  ["dreamPaused", "Dream Paused"],
  ["dreamQuota", "Dream Quota Reached"],
];

function useNotificationsPage(): Page {
  const status = usePushStatus();
  const enable = useEnablePush();
  const disable = useDisablePush();
  const { current, save } = useNotificationKinds();
  const value = status.data;
  const device: Field =
    value === "on" || value === "off"
      ? {
          description: "Studio notifies this device while the app is closed.",
          id: "device",
          kind: "toggle",
          label: `This ${deviceLabel}`,
          onChange: (on) => (on ? enable.mutate(deviceLabel) : disable.mutate()),
          value: value === "on",
        }
      : { id: "device", kind: "note", text: value ? PUSH_NOTES[value] : "Checking…" };
  const kinds = current.data;
  return {
    group: "Personal",
    icon: "flag",
    id: "notifications",
    sections: [
      { fields: [device], id: "device", title: "This Device" },
      {
        fields: kinds
          ? KINDS.map(([key, label]) => ({
              id: key,
              kind: "toggle" as const,
              label,
              onChange: (on: boolean) => save.mutate({ ...kinds, [key]: on }),
              value: kinds[key],
            }))
          : [{ id: "loading", kind: "note", text: current.isError ? "Could not load." : "…" }],
        id: "kinds",
        title: "Notify Me When",
      },
    ],
    title: "Notifications",
  };
}

function useDevicesPage(): Page {
  const { devices, remove } = useDevices();
  const { revoke, sessions } = useSessions();
  const forget = async (title: string, message: string, run: () => void) => {
    if (await confirm({ confirm: "Remove", message, title })) run();
  };
  const sections: FormSection[] = [
    {
      fields: (sessions.data ?? []).map((session) => ({
        action: {
          destructive: !session.current,
          key: "revoke",
          onPress: () =>
            void forget("Sign Out Session", "That device signs in again to use Studio.", () =>
              revoke.mutate(session.id),
            ),
          title: "Sign Out",
        },
        description: `Expires ${dateLabel(session.expiresAt)}`,
        id: session.id,
        kind: "button" as const,
        label: session.current ? "This Session" : `Signed In ${dateLabel(session.createdAt)}`,
      })),
      footer: sessions.isError ? "Sessions could not load." : undefined,
      id: "sessions",
      title: "Sessions",
    },
    {
      fields: (devices.data?.devices ?? []).map((device) => ({
        action: {
          destructive: true,
          key: "remove",
          onPress: () =>
            void forget("Remove Device", `${device.label} stops getting notifications.`, () =>
              remove.mutate(device.id),
            ),
          title: "Remove",
        },
        description: `${device.provider === "apns" ? "iPhone app" : "Web Push"} · since ${dateLabel(device.subscribedAt)}`,
        id: device.id,
        kind: "button" as const,
        label: device.label,
      })),
      footer: devices.data?.devices?.length ? undefined : "No devices get notifications.",
      id: "devices",
      title: "Notification Devices",
    },
  ];
  return { group: "Personal", icon: "settings", id: "devices", sections, title: "Devices" };
}

export function useSettingsPages(): Page[] {
  const me = useMe().data;
  const signOut = useSignOut();
  const { current, patch } = usePreferences();
  const history = current.data?.promptHistory !== false;
  const gallery = current.data ?? {};
  const admin = me?.role === "administrator";
  return [
    {
      group: "Personal",
      icon: "person",
      id: "account",
      sections: [
        {
          fields: [
            { id: "name", kind: "value", label: "Name", value: me?.name },
            {
              id: "role",
              kind: "value",
              label: "Access",
              value: admin ? "Administrator" : "Member",
            },
          ],
          id: "account",
        },
        {
          fields: [
            {
              action: {
                key: "sign-out",
                onPress: () => signOut.mutate(),
                title: "Sign Out",
              },
              description: "Signs this device out and stops its notifications.",
              id: "sign-out",
              kind: "button",
              label: "Sign Out",
            },
          ],
          id: "sign-out",
        },
      ],
      title: "Account",
    },
    useNotificationsPage(),
    useDevicesPage(),
    useQueuePage(admin),
    {
      group: "Personal",
      icon: "options",
      id: "preferences",
      sections: [
        {
          fields: [
            {
              description: "Keeps your prompts for Recent in the composer.",
              id: "history",
              kind: "toggle",
              label: "Prompt History",
              onChange: (on) => patch.mutate({ promptHistory: on }),
              value: history,
            },
          ],
          id: "prompts",
          title: "Prompts",
        },
        {
          fields: [
            {
              description: "Shows each item's caption, or its title, under its tile.",
              id: "captions",
              kind: "toggle",
              label: "Tile Captions",
              onChange: (on) => patch.mutate({ tileCaptions: on }),
              value: gallery.tileCaptions === true,
            },
            {
              id: "work",
              kind: "choice",
              label: "Unfinished Work",
              onChange: (value) =>
                patch.mutate({ galleryWork: WORK.find((each) => each.value === value)?.value }),
              options: WORK,
              style: "menu",
              value: gallery.galleryWork ?? "none",
            },
          ],
          footer: "Unfinished work shows at the top of the gallery while it runs.",
          id: "gallery",
          title: "Gallery",
        },
      ],
      title: "Preferences",
    },
    ...(me?.enabledPlugins?.includes("dream") && me.access.features?.dream !== false
      ? [
          {
            body: createElement(DreamSettings),
            group: "Personal",
            icon: "dream" as const,
            id: "dream",
            title: "Dream",
          },
        ]
      : []),
    ...tastePages(me?.enabledPlugins),
    ...(me?.enabledPlugins?.includes("mcp")
      ? [
          {
            body: createElement(McpPage),
            group: "Personal",
            icon: "share" as const,
            id: "mcp",
            title: "MCP",
          },
        ]
      : []),
    ...(me?.enabledPlugins?.includes("cloud")
      ? [
          {
            body: createElement(CloudPage),
            group: "Personal",
            icon: "image" as const,
            id: "cloud",
            title: "Cloud",
          },
        ]
      : []),
    ...useAdminPages(admin),
    ...shortcutsPages,
    {
      group: "Studio",
      icon: "details",
      id: "about",
      sections: [
        {
          fields: [
            { id: "version", kind: "value", label: "Version", value: me?.version },
            { id: "licence", kind: "value", label: "Licence", value: "AGPL-3.0" },
            {
              description:
                "Studio began as a fork of HEISS UI and uses code from J-AI Studio and MantineHub, each under the MIT licence.",
              id: "credits",
              kind: "value",
              label: "Credits",
              value: "HEISS UI, J-AI Studio, MantineHub",
            },
          ],
          id: "about",
        },
      ],
      title: "About",
    },
  ];
}
