import {
  Box,
  type ComboboxData,
  Divider,
  Grid,
  Group,
  NavLink,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { type FetchQueryOptions, useQueryClient } from "@tanstack/react-query";
import type { LucideIcon } from "lucide-react";
import {
  type ReactNode,
  Suspense,
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Link, useLocation, useNavigate } from "react-router";

import { LoadingState } from "./LoadingState";
import { SectionErrorBoundary } from "./SectionErrorBoundary";
import { toolbarHeight } from "./SectionToolbar";
import { TitleSelect } from "./TitleSelect";
import { usePhone } from "./usePhone";

import classes from "./WorkspaceSections.module.css";

/**
 * One Library or Settings section; `admin` sections are hidden from other accounts, `group` names the
 * run of sections it belongs to (Personal, Administration), `apart` sections
 * come last and sit at the foot of the desktop navigation below a divider, and the `initial` one
 * opens first instead of the first listed.
 */
interface SectionDefinition {
  label: string;
  icon: LucideIcon;
  admin?: boolean;
  apart?: boolean;
  group?: string;
  initial?: boolean;
}
type WorkspaceSection = SectionDefinition & { value: string };
const rememberWorkspaceScroll = "studio:remember-workspace-scroll";

/** Lists the sections the account may open, in definition order. */
export function visibleSections<Key extends string>(
  sections: Record<Key, SectionDefinition>,
  admin: boolean,
  available: (key: Key) => boolean = () => true,
): WorkspaceSection[] {
  return (Object.entries(sections) as [Key, SectionDefinition][])
    .filter(([key, section]) => (admin || !section.admin) && available(key))
    .map(([value, section]) => ({ value, ...section }));
}
/** The section open in the current route; an unknown or missing hash opens the initial one. */
export function useWorkspaceSection(sections: WorkspaceSection[]) {
  const location = useLocation();
  const active = (
    sections.find((section) => `#${section.value}` === location.hash) ||
    sections.find((section) => section.initial) ||
    sections[0]
  ).value;
  return { location, active };
}

/** Consecutive sections by their group; ungrouped ones form their own run. */
function groupSections(sections: WorkspaceSection[]) {
  const runs: [string, WorkspaceSection[]][] = [];
  for (const section of sections) {
    const group = section.group || "";
    const last = runs.at(-1);
    if (last && last[0] === group) last[1].push(section);
    else runs.push([group, [section]]);
  }
  return runs;
}

/** On phones the section selector replaces extra navigation below the modal title. */
export function WorkspaceSectionSelect({
  label,
  sections,
}: {
  label: string;
  sections: WorkspaceSection[];
}) {
  const { location, active } = useWorkspaceSection(sections);
  const navigate = useNavigate();
  const title = useRef<HTMLDivElement>(null);
  const option = ({ value, label }: WorkspaceSection) => ({ value, label });
  const data = groupSections(sections).flatMap<ComboboxData[number]>(([group, items]) =>
    group ? [{ group, items: items.map(option) }] : items.map(option),
  );
  return (
    <Group ref={title} gap="xs" wrap="nowrap">
      <Text component="span" size="xl" fw={600}>
        {label}
      </Text>
      <TitleSelect
        aria-label={`${label} Section`}
        data={data}
        value={active}
        onChange={(value) => {
          if (!value) return;
          title.current
            ?.closest('[role="dialog"]')
            ?.dispatchEvent(new Event(rememberWorkspaceScroll));
          navigate(
            { pathname: location.pathname, search: location.search, hash: `#${value}` },
            { replace: true, state: location.state },
          );
        }}
      />
    </Group>
  );
}

/**
 * Desktop navigation and mounted panes share the route-backed workspace modal. A section given as
 * a function places its heading itself, so its toolbar can sit beside it. The open section's and its
 * neighbours' `queries` load ahead, so a next visit shows its contents rather than a loader.
 */
export function WorkspaceSections({
  label,
  sections,
  content,
  queries = {},
}: {
  label: string;
  sections: WorkspaceSection[];
  content: Record<string, ReactNode | ((heading: ReactNode) => ReactNode)>;
  // Each query has its own data type.
  queries?: Record<string, FetchQueryOptions<any, any, any, any>[]>;
}) {
  const phone = usePhone();
  const client = useQueryClient();
  const { location, active } = useWorkspaceSection(sections);
  // Only what isn't loaded yet; a section refreshes its own as it opens.
  const prefetch = useEffectEvent((open: string) => {
    const at = sections.findIndex((section) => section.value === open);
    for (const { value } of sections.slice(Math.max(at - 1, 0), at + 2))
      for (const query of queries[value] ?? [])
        void client.prefetchQuery({ ...query, staleTime: Infinity });
  });
  useEffect(() => prefetch(active), [active]);
  const [visited, setVisited] = useState(() => new Set([active]));
  if (!visited.has(active)) setVisited(new Set([...visited, active]));
  // Sections share the workspace modal's scrolling body (the grid's parent), so each keeps its own
  // place there: a newly opened section starts at its top, a revisited one where it was left.
  const grid = useRef<HTMLDivElement>(null);
  const places = useRef(new Map<string, number>());
  const shown = useRef(active);
  // A section change can commit before the browser dispatches the last scroll event.
  const remember = useCallback(() => {
    const body = grid.current?.parentElement;
    if (body) places.current.set(shown.current, body.scrollTop);
  }, []);
  useEffect(() => {
    const body = grid.current?.parentElement;
    if (!body) return;
    const workspace = body.closest('[role="dialog"]');
    body.addEventListener("scroll", remember, { passive: true });
    workspace?.addEventListener(rememberWorkspaceScroll, remember);
    return () => {
      body.removeEventListener("scroll", remember);
      workspace?.removeEventListener(rememberWorkspaceScroll, remember);
    };
  }, [remember]);
  useLayoutEffect(() => {
    const body = grid.current?.parentElement;
    if (!body || shown.current === active) return;
    shown.current = active;
    body.scrollTo({ top: places.current.get(active) ?? 0, behavior: "instant" });
  }, [active]);
  const link = (section: WorkspaceSection) => (
    <NavLink
      key={section.value}
      component={Link}
      to={{ pathname: location.pathname, search: location.search, hash: `#${section.value}` }}
      replace
      state={location.state}
      onClick={remember}
      label={section.label}
      leftSection={<section.icon size={16} />}
      active={section.value === active}
      aria-current={section.value === active ? "page" : undefined}
    />
  );
  const apart = sections.filter((section) => section.apart);
  return (
    // Fills the modal body, so a section's loading and empty states centre in what it leaves.
    <Grid ref={grid} gap="xl" classNames={{ root: classes.grid, inner: classes.inner }}>
      {!phone && (
        <Grid.Col span={3}>
          <Stack component="nav" aria-label={`${label} Sections`} gap={4} className={classes.nav}>
            {groupSections(sections.filter((section) => !section.apart)).map(([group, items]) => (
              <Stack
                key={group || items[0].value}
                gap={4}
                role={group ? "group" : undefined}
                aria-label={group || undefined}
              >
                {group && (
                  <Text size="xs" fw={600} c="dimmed" px="sm" pt="xs">
                    {group}
                  </Text>
                )}
                {items.map(link)}
              </Stack>
            ))}
            {apart.length > 0 && (
              <Stack gap={4} mt="auto">
                <Divider my="xs" />
                {apart.map(link)}
              </Stack>
            )}
          </Stack>
        </Grid.Col>
      )}
      <Grid.Col span={phone ? 12 : 9} className={classes.body}>
        {sections.map((section) => (
          <SectionPane
            key={section.value}
            label={label}
            section={section}
            body={content[section.value]}
            phone={phone}
            shown={section.value === active}
            visited={visited.has(section.value)}
          />
        ))}
      </Grid.Col>
    </Grid>
  );
}

/**
 * One section's pane. A pane that stays hidden skips its parent's renders, so switching sections
 * renders only the two whose visibility changes; it takes the latest content when shown again.
 */
const SectionPane = memo(
  function SectionPane({
    label,
    section,
    body,
    phone,
    shown,
    visited,
  }: {
    label: string;
    section: WorkspaceSection;
    body: ReactNode | ((heading: ReactNode) => ReactNode);
    phone: boolean;
    shown: boolean;
    visited: boolean;
  }) {
    // Phones name the section in the header's Section Select already.
    const heading = !phone && (
      <Title
        order={3}
        size="h4"
        mih={toolbarHeight}
        display="flex"
        style={{ alignItems: "center" }}
      >
        {section.label}
      </Title>
    );
    return (
      <Box
        component="section"
        aria-label={`${label}: ${section.label}`}
        hidden={!shown}
        className={classes.section}
      >
        <Stack flex={1}>
          {typeof body !== "function" && heading}
          {visited && (
            <SectionErrorBoundary label={section.label}>
              <Suspense fallback={<LoadingState label={`Loading ${section.label}`} fill />}>
                {typeof body === "function" ? body(heading) : body}
              </Suspense>
            </SectionErrorBoundary>
          )}
        </Stack>
      </Box>
    );
  },
  (previous, next) =>
    !previous.shown &&
    !next.shown &&
    previous.visited === next.visited &&
    previous.phone === next.phone,
);
