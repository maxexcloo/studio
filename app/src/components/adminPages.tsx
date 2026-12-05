// Administration, for administrators only: accounts, groups, uncensored models, where work runs,
// Dream Policy, usage and gallery upkeep.
import { lazy } from "react";

import { useMe } from "@/data/settings";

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

export function useAdminPages(admin: boolean): Page[] {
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
  ];
}
