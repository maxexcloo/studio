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
import { icons } from "../../ui/icons";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { galleryViewPath } from "../gallery/viewerLink";
import { ComparisonRating } from "./ComparisonRating";
import { type Comparison, summaryOf } from "./comparisons";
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
}

/** A comparison's Back, title and summary, layout switch and actions. */
export function CompareHeader({
  title,
  summary,
  actions,
  sides,
}: {
  title: string;
  summary: ReactNode;
  actions?: ReactNode;
  sides: Sides;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const { comparisonSearch, fromComparison } = (location.state as CompareState | null) ?? {};
  const back =
    fromComparison ?? `${galleryViewPath("image", "comparisons")}${comparisonSearch ?? ""}`;
  const backLabel = fromComparison ? "Back to Comparison" : "Back to Comparisons";
  // Back goes back in history when it came from there, keeping that page's scroll.
  const leave = (event: MouseEvent) => {
    if (comparisonSearch === undefined && !fromComparison) return;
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
            <ArrowLeft size={18} />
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
      <Group gap={4} justify="flex-end" wrap="nowrap" className={classes.actions}>
        {actions}
      </Group>
    </div>
  );
}

/** A saved comparison's summary: its variants, winner, archive and the comparison it came from. */
export function ComparisonSummary({ comparison }: { comparison: Comparison }) {
  const location = useLocation();
  return (
    <>
      {summaryOf(comparison)}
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

/** A saved comparison's rating and ⋯ menu. */
export function ComparisonActions({
  comparison,
  menu,
}: {
  comparison: Comparison;
  menu: ReturnType<typeof useComparisonMenu>;
}) {
  const [opened, setOpened] = useState(false);
  const bounds = useActionMenuBounds(opened);
  return (
    <>
      <ComparisonRating comparison={comparison} />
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
              <icons.more size={18} />
            </ActionIcon>
          </Menu.Target>
        </PopupTooltip>
        <Menu.Dropdown>
          {opened && (
            <ActionMenuItems
              groups={menu
                .groups(comparison)
                .filter((group) => group.every(({ id }) => id !== "like" && id !== "dislike"))}
            />
          )}
        </Menu.Dropdown>
      </Menu>
    </>
  );
}
