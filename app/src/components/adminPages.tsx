// Administration, for administrators only: accounts, groups, uncensored models, where work runs,
// Dream Policy, usage, gallery upkeep and the services Studio depends on.
import { lazy } from "react";

import { useMe, useServices } from "@/data/settings";
import type { Tone } from "@/ui/types";

import type { Page } from "./pages";

// The bodies load together when a page first opens, so members never download them.
const body = (name: keyof typeof import("./admin/bodies")) =>
  lazy(() => import("./admin/bodies").then((module) => ({ default: module[name] })));
const AccountList = body("AccountList");
const GroupList = body("GroupList");
const DreamPolicy = body("DreamPolicy");
const GalleryUpkeep = body("GalleryUpkeep");
const ModelPolicy = body("ModelPolicy");
const UsageStatistics = body("UsageStatistics");
const WorkDefaults = body("WorkDefaults");

const TONES: Record<string, Tone> = {
  configured: "ok",
  offline: "bad",
  ready: "ok",
  unavailable: "warn",
};

export function useAdminPages(admin: boolean): Page[] {
  const services = useServices(admin);
  const dream = !!useMe().data?.enabledPlugins?.includes("dream");
  if (!admin) return [];
  return [
    {
      body: <AccountList />,
      group: "Administration",
      icon: "person",
      id: "accounts",
      title: "Accounts",
    },
    {
      body: <GroupList />,
      group: "Administration",
      icon: "library",
      id: "groups",
      title: "Groups",
    },
    {
      body: <ModelPolicy />,
      group: "Administration",
      icon: "flag",
      id: "model-policy",
      title: "Uncensored Models",
    },
    {
      body: <WorkDefaults />,
      group: "Administration",
      icon: "create",
      id: "work",
      title: "Where Work Runs",
    },
    ...(dream
      ? [
          {
            body: <DreamPolicy />,
            group: "Administration",
            icon: "dream" as const,
            id: "dream-policy",
            title: "Dream Policy",
          },
        ]
      : []),
    {
      body: <UsageStatistics />,
      group: "Administration",
      icon: "history",
      id: "usage",
      title: "Usage Statistics",
    },
    {
      body: <GalleryUpkeep />,
      group: "Administration",
      icon: "gallery",
      id: "gallery-upkeep",
      title: "Gallery Upkeep",
    },
    {
      group: "Administration",
      icon: "options",
      id: "services",
      sections: [
        {
          fields: (services.data ?? []).map((service) => ({
            description: `${service.models} ${service.models === 1 ? "Model" : "Models"}`,
            id: service.id,
            kind: "value" as const,
            label: service.id,
            tone: TONES[service.state],
            value: service.state[0]?.toUpperCase() + service.state.slice(1),
          })),
          footer: services.isError ? "Service status could not load." : undefined,
          id: "services",
        },
      ],
      title: "Services",
    },
  ];
}
