import {
  ActionIcon,
  Group,
  Menu,
  ScrollArea,
  SegmentedControl,
  Tooltip,
  VisuallyHidden,
} from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { type DreamState, api, dreamKeys, dreamQueries } from "studio-web";

import { iconSizes } from "../../theme";
import { icons } from "../../ui/icons";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { plural } from "../../ui/plural";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { ToolbarAction } from "../../ui/SectionToolbar";
import { usePhone } from "../../ui/usePhone";
import { ViewMenu } from "../../ui/ViewMenu";
import { useRemembered } from "../auth/useRemembered";
import type { DreamKind } from "./cards";
import { DreamAllocation } from "./DreamAllocation";
import { DreamDeckView } from "./DreamDeckView";
import { DreamPast } from "./DreamPast";
import { DreamProjects } from "./DreamProjects";
import { DreamSettings } from "./DreamSettings";

import toolbarClasses from "../../ui/PageToolbar.module.css";
import classes from "./DreamPage.module.css";

const views = [
  [
    { value: "dream", label: "Dream" },
    { value: "projects", label: "Projects" },
    { value: "past", label: "Past" },
  ],
] as const;
type View = (typeof views)[number][number]["value"];
const kindLabels = { image: "Images", video: "Videos" };

/** Records the visit once Dream opens, so project results made since show as new. */
function useVisit() {
  const client = useQueryClient();
  const visit = useMutation({
    mutationFn: () => api.request("POST /api/plugins/dream/visit"),
    meta: { inlineError: true },
    onSuccess: ({ visitedAt }) =>
      client.setQueryData<DreamState>(
        dreamKeys.state,
        (state) => state && { ...state, lastVisit: visitedAt },
      ),
  });
  const send = visit.mutate;
  const [sent, setSent] = useState(false);
  useEffect(() => {
    if (sent) return;
    setSent(true);
    send();
  }, [sent, send]);
}

/** Dream's deck of unseen results, and the views around it. */
export function DreamPage() {
  const phone = usePhone();
  const location = useLocation();
  const navigate = useNavigate();
  const params = useParams();
  const [kind, setKind] = useRemembered<DreamKind>("dream-media", "image");
  const [creating, setCreating] = useState(false);
  const [setting, setSetting] = useState(false);
  const state = useQuery(dreamQueries.state());
  const param = params.projectId ? "projects" : params.view;
  const { value: view, label: viewLabel } =
    views.flat().find(({ value }) => value === param) ?? views[0][0];
  if (view !== "projects" && creating) setCreating(false);
  useVisit();
  const data = state.data;
  const pause = useMutation({
    mutationFn: (paused: boolean) =>
      api.request(paused ? "POST /api/plugins/dream/pause" : "POST /api/plugins/dream/resume"),
  });
  const counts = data?.effective.enabled ? data.counts : undefined;
  const waitingId = useId();
  const waiting =
    counts &&
    `${plural(counts.image.ready, "image")} and ${plural(counts.video.ready, "video")} waiting`;
  // A paused, empty deck shows its own filled Resume, so the toolbar doesn't repeat it.
  const toggle =
    data?.effective.enabled && !(data.paused && view === "dream" && data.counts[kind].ready === 0);
  const selector = view !== "projects" && (
    <SegmentedControl
      aria-label="Dream Media"
      size={phone ? "xs" : undefined}
      value={kind}
      onChange={(value) => setKind(value as DreamKind)}
      data={(["image", "video"] as const).map((each) => ({
        value: each,
        label: (
          <span className={classes.count} data-label={`${kindLabels[each]} (00)`}>
            <span>
              {view === "dream" && counts
                ? `${kindLabels[each]} (${counts[each].ready})`
                : kindLabels[each]}
            </span>
          </span>
        ),
      }))}
    />
  );
  return (
    <div className={classes.page}>
      <VisuallyHidden component="h1">{viewLabel}</VisuallyHidden>
      <div className={toolbarClasses.band}>
        <Group role="group" aria-label="Dream Toolbar" gap="xs" mih={44} wrap="nowrap">
          <ViewMenu<View>
            label="Dream View"
            value={view}
            groups={views}
            describedBy={waiting ? waitingId : undefined}
            onChange={(name) => void navigate(name === "dream" ? "/dream" : `/dream/${name}`)}
          />
          {waiting && <VisuallyHidden id={waitingId}>{waiting}</VisuallyHidden>}
          {selector}
          <Group gap={4} wrap="nowrap" ml="auto">
            {data && <DreamAllocation state={data} />}
            {data && toggle && (
              <Tooltip label={data.paused ? "Resume Dream" : "Pause Dream"}>
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  aria-label={data.paused ? "Resume Dream" : "Pause Dream"}
                  disabled={pause.isPending}
                  onClick={() => pause.mutate(!data.paused)}
                >
                  {data.paused ? (
                    <icons.resume size={iconSizes.lg} />
                  ) : (
                    <icons.pause size={iconSizes.lg} />
                  )}
                </ActionIcon>
              </Tooltip>
            )}
            {view === "projects" && (
              <ToolbarAction
                label="New Project"
                icon={icons.add}
                onClick={() => setCreating(true)}
              />
            )}
            <Menu position="bottom-end">
              <PopupTooltip label="Dream Menu">
                <Menu.Target>
                  <ActionIcon variant="subtle" color="gray" aria-label="Dream Menu">
                    <icons.more size={iconSizes.lg} />
                  </ActionIcon>
                </Menu.Target>
              </PopupTooltip>
              <Menu.Dropdown>
                <Menu.Item
                  leftSection={<icons.settings size={iconSizes.md} />}
                  onClick={() => setSetting(true)}
                >
                  Dream Settings…
                </Menu.Item>
                <Menu.Item
                  component={Link}
                  to="/settings#taste"
                  state={{ backgroundLocation: location }}
                  leftSection={<icons.taste size={iconSizes.md} />}
                >
                  Taste
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
            {setting && <DreamSettings onClose={() => setSetting(false)} />}
          </Group>
        </Group>
      </div>
      {view === "past" ? (
        <DreamPast key={kind} kind={kind} />
      ) : view === "projects" ? (
        <ScrollArea flex={1} mih={0} classNames={{ viewport: classes.workspace }}>
          <DreamProjects
            projectId={Number(params.projectId) || undefined}
            creating={creating}
            onCloseCreate={() => setCreating(false)}
          />
        </ScrollArea>
      ) : state.isPending ? (
        <LoadingState fill label="Loading Dream" />
      ) : state.isError ? (
        <LoadFailed error={state.error}>Couldn't load Dream.</LoadFailed>
      ) : (
        <DreamDeckView key={kind} kind={kind} state={state.data} />
      )}
    </div>
  );
}
