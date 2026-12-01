import { Alert, Stack } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import type { ComponentProps } from "react";

import { usageStatisticsSetting } from "../../../../shared/usage-statistics";
import { compareNames } from "../../ui/DataTable";
import { LoadingState } from "../../ui/LoadingState";
import { SettingGroup } from "../../ui/SettingRows";
import { useAccount } from "../auth/AccountGate";
import { accountAdminQuery } from "./AccountAdmin";
import { DeleteFailedItems } from "./DeleteFailedItems";
import { type Flag, deploymentQuery, useDeploymentSetting } from "./deployment";
import { DeploymentFlagRow } from "./DeploymentFlagRow";
import { GalleryPass } from "./GalleryPass";
import { ClearUsageStatistics, UsageStatistics } from "./UsageStatistics";

/** Background work with a maintenance pass over existing results. */
const passes: Record<string, Omit<ComponentProps<typeof GalleryPass>, "label">> = {
  STUDIO_GALLERY_CAPTIONS: {
    route: "/api/gallery/captions",
    description: "Caption existing gallery images.",
    remaining: "to caption",
    progressLabel: "Caption Progress",
    scopeLabel: "Images to Caption",
  },
  STUDIO_GALLERY_TITLES: {
    route: "/api/gallery/titles",
    description: "Title existing results from their prompts.",
    remaining: "to title",
    progressLabel: "Title Progress",
  },
  STUDIO_NEXT_STEPS: {
    route: "/api/gallery/suggestions",
    description: "Retry missing suggestions for recent results.",
    remaining: "to prepare",
    progressLabel: "Suggestions Progress",
  },
  STUDIO_IMAGE_SEARCH: {
    route: "/api/gallery/embeddings",
    description: "Index existing gallery images for search.",
    remaining: "to index",
    progressLabel: "Index Progress",
  },
};

/** Settings › Studio: the work Studio does on its own, and failed items. */
export function StudioSettings() {
  const account = useAccount().data;
  const multiUser = account?.mode === "multi-user";
  const users = useQuery({ ...accountAdminQuery, enabled: multiUser });
  const deployment = useQuery(deploymentQuery);
  const save = useDeploymentSetting();
  if (deployment.isPending) return <LoadingState label="Loading Studio" fill />;
  if (deployment.error) return <Alert color="red">{deployment.error.message}</Alert>;
  const catalogue = [...deployment.data.catalogue].sort((a, b) => compareNames(a.label, b.label));
  const usage = catalogue.find((flag) => flag.key === usageStatisticsSetting);
  const metadata = catalogue.filter(({ key }) =>
    ["STUDIO_GALLERY_CAPTIONS", "STUDIO_GALLERY_TITLES"].includes(key),
  );
  const taste = catalogue.find(({ key }) => key === "STUDIO_TASTE_UPDATES");
  const background = catalogue.filter(
    ({ key }) =>
      ![
        ...metadata.map(({ key }) => key),
        "STUDIO_SELF_REVIEW",
        usageStatisticsSetting,
        taste?.key,
      ].includes(key),
  );
  const flagRow = (flag: Flag) => (
    <DeploymentFlagRow
      key={flag.key}
      flag={flag}
      onChange={(value) => save.mutate({ key: flag.key, value })}
    />
  );
  const usersForPass = multiUser
    ? [
        { value: "all", label: "All Users" },
        { value: "me", label: "My User", ownerId: account?.account?.id },
        ...(users.data?.accounts ?? [])
          .filter(({ id }) => id !== account?.account?.id)
          .map(({ id, username }) => ({ value: id, label: username }))
          .sort((a, b) => compareNames(a.label, b.label)),
      ]
    : undefined;
  const passRows = catalogue.flatMap((flag) => {
    const info = passes[flag.key];
    if (!info) return [];
    return [<GalleryPass key={flag.key} {...info} label={flag.label} users={usersForPass} />];
  });
  return (
    <Stack gap="lg">
      <SettingGroup title="Background AI">{background.map(flagRow)}</SettingGroup>
      {metadata.length > 0 && (
        <SettingGroup title="Gallery Metadata">{metadata.map(flagRow)}</SettingGroup>
      )}
      {passRows.length > 0 && <SettingGroup title="Maintenance">{passRows}</SettingGroup>}
      {taste && <SettingGroup title="Taste">{flagRow(taste)}</SettingGroup>}
      <UsageStatistics settings={usage && flagRow(usage)} />
      <SettingGroup danger>
        <ClearUsageStatistics />
        <DeleteFailedItems />
      </SettingGroup>
    </Stack>
  );
}
