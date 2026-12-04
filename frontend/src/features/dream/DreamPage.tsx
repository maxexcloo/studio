import {
  ActionIcon,
  Button,
  Group,
  Menu,
  ScrollArea,
  SegmentedControl,
  Stack,
  Text,
  Tooltip,
  VisuallyHidden,
} from "@mantine/core";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { type SetStateAction, useEffect, useId, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router";

import { dreamCardCounts } from "../../../../shared/dream";
import { plural } from "../../../../shared/plural";
import { post } from "../../api";
import { menuWidth } from "../../theme";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { ToolbarAction } from "../../ui/SectionToolbar";
import { useFailureBanner } from "../../ui/useFailureBanner";
import { usePhone } from "../../ui/usePhone";
import { ViewMenu } from "../../ui/ViewMenu";
import { useRemembered } from "../auth/useRemembered";
import { galleryViewPath } from "../gallery/viewerLink";
import { DiscardedDreams } from "./DiscardedDreams";
import { DreamAllocation } from "./DreamAllocation";
import { DreamDeck } from "./DreamDeck";
import { DreamHistory } from "./DreamHistory";
import { DreamProjects } from "./DreamProjects";
import { lockedByAdministrator, useDreamSettings } from "./DreamSettings";
import { DreamWeek } from "./DreamWeek";
import {
  type Dream,
  type DreamItem,
  type DreamMedia,
  discardedQuery,
  dreamQuery,
  dreamQuota,
  historyQuery,
} from "./queries";
import type { Judgement } from "./verdicts";

import toolbarClasses from "../../ui/PageToolbar.module.css";
import classes from "./DreamPage.module.css";

/** The Dream deck once every card is judged or while Dream is off. */
function Empty({ dream }: { dream: Dream }) {
  const save = useDreamSettings();
  useFailureBanner(save.error);
  if (!dream.settings.enabled)
    return (
      <EmptyState
        fill
        action={
          dream.locked.includes("enabled") ? (
            <Text size="xs">{lockedByAdministrator}</Text>
          ) : (
            <Stack align="center" gap="sm">
              <Button
                leftSection={<icons.resume size={16} />}
                loading={save.isPending}
                onClick={() => save.mutate({ enabled: true })}
              >
                Turn On
              </Button>
            </Stack>
          )
        }
      >
        Dream is off.
      </EmptyState>
    );
  if (dream.status === "paused") return <EmptyState fill>Dream is paused.</EmptyState>;
  const quota = dreamQuota(dream);
  return (
    <EmptyState
      fill
      action={
        <Stack gap={4} fz="xs">
          <span>{dream.reason || "Dream works when the queue is free."}</span>
          {quota && <span>{quota}</span>}
        </Stack>
      }
    >
      Nothing new yet.
    </EmptyState>
  );
}

const views = [
  [
    { value: "dream", label: "Dream" },
    { value: "projects", label: "Projects" },
    { value: "review", label: "Review" },
    { value: "week", label: "This Week" },
  ],
  [
    { value: "discarded", label: "Discards" },
    { value: "history", label: "History" },
  ],
] as const;
const mediaLabels = { image: "Images", video: "Videos" };

/** Dream's unseen results and comparisons and their related views. Review opens Gallery Review. */
export function DreamPage({ onClose }: { onClose: () => void }) {
  const phone = usePhone();
  const location = useLocation();
  const [titleTarget, setTitleTarget] = useState<HTMLDivElement | null>(null);
  const [media, setMedia] = useRemembered<DreamMedia>("dream-media", "image");
  const [dreamDecided, setDreamDecided] = useState<Set<string>>(() => new Set());
  const [returned, setReturned] = useState<DreamItem[]>([]);
  const [histories, setHistories] = useState<Partial<Record<string, Judgement[]>>>({});
  const [creatingProject, setCreatingProject] = useState(false);
  const client = useQueryClient();
  const dream = useQuery(dreamQuery);
  const save = useDreamSettings();
  const params = useParams();
  const param = params.projectId ? "projects" : params.view;
  const { value: view, label: viewLabel } =
    views.flat().find(({ value }) => value === param) ?? views[0][0];
  if (view !== "projects" && creatingProject) setCreatingProject(false);
  const navigate = useNavigate();
  const visited = useRef(false);
  const reviewing = view === "review";
  useEffect(() => {
    if (reviewing || visited.current) return;
    visited.current = true;
    void post("/api/dream/visit")
      .then(() => client.invalidateQueries({ queryKey: dreamQuery.queryKey, exact: true }))
      .catch(() => undefined);
  }, [client, reviewing]);
  const data = dream.data;
  const deckUnseen = data?.settings.enabled
    ? [
        ...data.unseen,
        ...returned.filter((item) => !data.unseen.some((listed) => listed.id === item.id)),
      ].filter((item) => !dreamDecided.has(item.id))
    : [];
  const count = data && dreamCardCounts(deckUnseen, data.settings);
  // The media selector counts what each media holds in this view: waiting cards, History's
  // entries or Discards.
  const activity = {
    image: useQuery({ ...historyQuery("image"), enabled: view === "history" }).data,
    video: useQuery({ ...historyQuery("video"), enabled: view === "history" }).data,
  };
  const discards = {
    image: useInfiniteQuery({ ...discardedQuery("image"), enabled: view === "discarded" }).data,
    video: useInfiniteQuery({ ...discardedQuery("video"), enabled: view === "discarded" }).data,
  };
  const counted = (kind: DreamMedia) =>
    view === "history"
      ? activity[kind]?.items.length
      : view === "discarded"
        ? discards[kind]?.pages[0]?.total
        : count?.[kind === "image" ? "images" : "videos"];
  const deckKey = `${view}:${media}`;
  const history = histories[deckKey] ?? [];
  const setHistory = (update: SetStateAction<Judgement[]>) =>
    setHistories((previous) => ({
      ...previous,
      [deckKey]: typeof update === "function" ? update(previous[deckKey] ?? []) : update,
    }));
  const waitingId = useId();
  const waiting =
    count && `${plural(count.images, "image")} and ${plural(count.videos, "video")} waiting`;
  const selector = view !== "projects" && view !== "week" && (
    <SegmentedControl
      aria-label="Dream Media"
      size={phone ? "xs" : undefined}
      value={media}
      onChange={(value) => setMedia(value as DreamMedia)}
      data={(["image", "video"] as const).map((kind) => ({
        value: kind,
        label: (
          <span className={classes.count} data-label={`${mediaLabels[kind]} (00)`}>
            <span>
              {counted(kind) === undefined
                ? mediaLabels[kind]
                : `${mediaLabels[kind]} (${counted(kind)})`}
            </span>
          </span>
        ),
      }))}
    />
  );
  if (reviewing) return <Navigate to={galleryViewPath(media, "review")} replace />;
  return (
    <div className={classes.page}>
      <VisuallyHidden component="h1">{viewLabel}</VisuallyHidden>
      <header className={`${toolbarClasses.band} ${classes.toolbar}`}>
        <Tooltip label="Close Dream">
          <ActionIcon variant="subtle" color="gray" aria-label="Close Dream" onClick={onClose}>
            <X size={20} />
          </ActionIcon>
        </Tooltip>
        <div className={classes.toolbarTitle}>
          <div ref={setTitleTarget} className={classes.titleTarget} />
          <Text className={classes.viewTitle} size="sm" fw={700}>
            {viewLabel}
          </Text>
        </div>
        <Group
          role="group"
          aria-label="Dream Toolbar"
          className={classes.toolbarControls}
          gap="xs"
          mih={44}
          wrap="nowrap"
        >
          <ViewMenu
            label="Dream View"
            value={view}
            groups={views}
            describedBy={waiting ? waitingId : undefined}
            onChange={(name) => navigate(name === "dream" ? "/dream" : `/dream/${name}`)}
          />
          {waiting && <VisuallyHidden id={waitingId}>{waiting}</VisuallyHidden>}
          {selector}
          <Group gap={4} wrap="nowrap" ml="auto">
            {data?.settings.enabled && (
              <Tooltip label={data.settings.paused ? "Resume Dream" : "Pause Dream"}>
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  aria-label={data.settings.paused ? "Resume Dream" : "Pause Dream"}
                  loading={save.isPending}
                  onClick={() => save.mutate({ paused: !data.settings.paused })}
                >
                  {data.settings.paused ? <icons.resume size={18} /> : <icons.pause size={18} />}
                </ActionIcon>
              </Tooltip>
            )}
            {view === "projects" && (
              <ToolbarAction
                label="New Project"
                icon={icons.add}
                onClick={() => setCreatingProject(true)}
              />
            )}
            <Menu position="bottom-end" width={menuWidth}>
              <PopupTooltip label="Dream Menu">
                <Menu.Target>
                  <ActionIcon variant="subtle" color="gray" aria-label="Dream Menu">
                    <icons.more size={18} />
                  </ActionIcon>
                </Menu.Target>
              </PopupTooltip>
              <Menu.Dropdown>
                {data && <DreamAllocation dream={data} />}
                {[
                  { page: "dream", label: "Settings", icon: icons.settings },
                  { page: "learnt-taste", label: "Learnt Taste", icon: icons.like },
                  { page: "taste", label: "Taste Preferences", icon: icons.taste },
                ].map(({ page, label, icon: Icon }) => (
                  <Menu.Item
                    key={page}
                    component={Link}
                    to={`/settings#${page}`}
                    state={{ backgroundLocation: location }}
                    leftSection={<Icon size={16} />}
                  >
                    {label}
                  </Menu.Item>
                ))}
                <Menu.Divider />
                <Menu.Item
                  component={Link}
                  to="/images"
                  replace
                  leftSection={<icons.image size={16} />}
                >
                  Images
                </Menu.Item>
                <Menu.Item
                  component={Link}
                  to="/videos"
                  replace
                  leftSection={<icons.video size={16} />}
                >
                  Videos
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        </Group>
      </header>
      {view === "discarded" ? (
        <DiscardedDreams key={media} media={media} />
      ) : view === "history" ? (
        <DreamHistory media={media} />
      ) : view === "week" ? (
        <ScrollArea flex={1} mih={0} classNames={{ viewport: classes.workspace }}>
          <DreamWeek />
        </ScrollArea>
      ) : view === "projects" ? (
        <ScrollArea flex={1} mih={0} classNames={{ viewport: classes.workspace }}>
          <Stack flex={1} gap="lg" pb="md">
            <DreamProjects
              creating={creatingProject}
              onCloseCreate={() => setCreatingProject(false)}
            />
          </Stack>
        </ScrollArea>
      ) : dream.isPending ? (
        <LoadingState fill label="Loading Dream" />
      ) : dream.isError ? (
        <LoadFailed error={dream.error}>Couldn't load Dream.</LoadFailed>
      ) : (
        <DreamDeck
          key={deckKey}
          titleTarget={titleTarget}
          media={media}
          items={deckUnseen}
          setDecided={setDreamDecided}
          history={history}
          setHistory={setHistory}
          returnItems={(items) =>
            setReturned((previous) => [
              ...previous.filter((item) => !items.some((restored) => restored.id === item.id)),
              ...items,
            ])
          }
          empty={<Empty dream={data!} />}
        />
      )}
    </div>
  );
}
