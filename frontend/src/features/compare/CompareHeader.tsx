import {
  ActionIcon,
  Anchor,
  Group,
  Menu,
  SegmentedControl,
  Stack,
  Text,
  Title,
  Tooltip,
} from "@mantine/core";
import { ArrowLeft } from "lucide-react";
import { type MouseEvent, type ReactNode, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";

import { menuWidth } from "../../theme";
import { ActionMenuItems, useActionMenuBounds } from "../../ui/ActionMenu";
import { findAction } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { galleryPath, type GalleryState, galleryViewPath } from "../gallery/viewerLink";
import { type Comparison, kindOf, summaryOf } from "./comparisons";
import type { useComparisonMenu } from "./useComparisonMenu";
import type { Sides } from "./useComparisonSides";

import classes from "./ComparePage.module.css";

export type Layout = "scroll" | "side" | "split";

/** Where the page was opened from, so Back returns there. */
export interface CompareState {
  /** The Comparisons list's search. */
  comparisonSearch?: string;
  /** The comparison a Source Comparison link left. */
  fromComparison?: string;
  /** The result an Open Comparison link left. */
  fromResult?: string;
}

/** A comparison's Back, title and summary, layout switch, shortcuts and actions. */
export function CompareHeader({
  title,
  summary,
  shortcuts,
  actions,
  sides,
}: {
  title: string;
  summary: ReactNode;
  shortcuts: ReactNode;
  actions?: ReactNode;
  sides: Sides;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const { comparisonSearch, fromComparison, fromResult } =
    (location.state as CompareState | null) ?? {};
  const back =
    fromComparison ??
    fromResult ??
    `${galleryViewPath("image", "comparisons")}${comparisonSearch ?? ""}`;
  const backLabel = fromComparison
    ? "Back to Comparison"
    : fromResult
      ? "Back to Result"
      : "Back to Comparisons";
  // Back goes back in history when it came from there, keeping that page's scroll.
  const leave = (event: MouseEvent) => {
    if (comparisonSearch === undefined && !fromComparison && !fromResult) return;
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void navigate(-1);
  };
  return (
    <div className={classes.header}>
      <Group gap="xs" wrap="nowrap" miw={0} className={classes.identity}>
        <Tooltip label={backLabel}>
          <ActionIcon
            component={Link}
            to={back}
            onClick={leave}
            variant="subtle"
            color="gray"
            aria-label={backLabel}
          >
            <ArrowLeft />
          </ActionIcon>
        </Tooltip>
        <Stack gap={0} miw={0}>
          <Title order={1} fz="md" fw={600} lh={1.3} lineClamp={1} title={title}>
            {title}
          </Title>
          <Text size="xs" c="dimmed" truncate>
            {summary}
          </Text>
        </Stack>
      </Group>
      <SegmentedControl
        className={classes.layoutSwitch}
        aria-label="Compare Layout"
        size="xs"
        value={sides.layout}
        onChange={(value) => sides.changeLayout(value as Layout)}
        data={[
          { value: "side", label: "Side by Side" },
          { value: "scroll", label: "Scroll" },
          ...(sides.canSplit ? [{ value: "split", label: "Split" }] : []),
        ]}
      />
      <Group gap="2xs" justify="flex-end" wrap="nowrap" className={classes.actions}>
        {shortcuts}
        {actions}
      </Group>
    </div>
  );
}

/**
 * A saved comparison's summary: its variants, winner, the seed they share, archive and the
 * comparison it came from.
 */
export function ComparisonSummary({ comparison }: { comparison: Comparison }) {
  const location = useLocation();
  return (
    <>
      {summaryOf(comparison)}
      {comparison.seed !== undefined && ` · Seed ${comparison.seed}`}
      {comparison.archivedAt !== undefined && " · Archived"}
      {comparison.parentId !== undefined && (
        <>
          {" · "}
          <Anchor
            component={Link}
            to={`/compare/${comparison.parentId}`}
            state={{ fromComparison: location.pathname } satisfies CompareState}
            inherit
          >
            Source Comparison
          </Anchor>
        </>
      )}
    </>
  );
}

/**
 * A saved comparison's Compare Again, Show in Gallery for the results it generated, and ⋯ for the
 * rest of its actions; its sides carry the ratings.
 */
export function ComparisonActions({
  comparison,
  menu,
}: {
  comparison: Comparison;
  menu: ReturnType<typeof useComparisonMenu>;
}) {
  const [opened, setOpened] = useState(false);
  const bounds = useActionMenuBounds(opened);
  const groups = menu.groups(comparison);
  const again = findAction(groups, "again");
  const generated = comparison.variants?.some((variant) => variant.jobId !== undefined);
  return (
    <>
      {again && (
        <Tooltip label={again.label}>
          <ActionIcon
            variant="subtle"
            color="gray"
            aria-label={again.label}
            disabled={again.loading}
            onClick={again.onClick}
          >
            <icons.retry />
          </ActionIcon>
        </Tooltip>
      )}
      {generated && (
        <Tooltip label="Show in Gallery">
          <ActionIcon
            component={Link}
            to={galleryPath(kindOf(comparison))}
            state={{ set: `compare:${comparison.id}` } satisfies GalleryState}
            variant="subtle"
            color="gray"
            aria-label="Show in Gallery"
          >
            <icons.gallery />
          </ActionIcon>
        </Tooltip>
      )}
      <Menu
        {...bounds}
        opened={opened}
        onChange={setOpened}
        position="bottom-end"
        width={menuWidth}
      >
        <PopupTooltip label="Comparison Actions">
          <Menu.Target>
            <ActionIcon variant="subtle" color="gray" aria-label="Comparison Actions">
              <icons.more />
            </ActionIcon>
          </Menu.Target>
        </PopupTooltip>
        <Menu.Dropdown>
          {opened && (
            <ActionMenuItems
              groups={groups
                .map((group) => group.filter(({ id }) => id !== "again"))
                .filter((group) => group.every(({ id }) => id !== "like" && id !== "dislike"))}
            />
          )}
        </Menu.Dropdown>
      </Menu>
    </>
  );
}
