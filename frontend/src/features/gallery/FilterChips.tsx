import { Button, Group, Scroller, SegmentedControl } from "@mantine/core";
import { ChevronDown, X } from "lucide-react";
import { type ReactNode, useState } from "react";

import { iconSizes } from "../../theme";
import { ChipPopup } from "../../ui/ChipPopup";
import { chipProps } from "../generation/chip";

import classes from "./GalleryFilters.module.css";

/** An active filter's chip; one with a `choice` opens it beside its remove button, to change in place. */
export interface FilterChip {
  key: string;
  label: string;
  remove: () => void;
  choice?: {
    label: string;
    value: string;
    options: { value: string; label: string }[];
    onChange: (value: string) => void;
  };
}
/**
 * Every image list's toolbar shares these parts: the active filters as removable chips with
 * Clear All, and the control that opens Gallery Filters.
 */
export function FilterChips({
  chips,
  onClear,
  children,
  wrap = false,
}: {
  chips: FilterChip[];
  onClear?: () => void;
  children?: ReactNode;
  wrap?: boolean;
}) {
  const contents = (
    <Group
      gap="xs"
      wrap={wrap ? "wrap" : "nowrap"}
      py="2xs"
      role="group"
      aria-label="Active Filters"
      className={wrap ? classes.wrappedChips : undefined}
    >
      {chips.map((chip) =>
        chip.choice ? (
          <ChoiceChip key={chip.key} chip={chip} choice={chip.choice} />
        ) : (
          <Button
            key={chip.key}
            {...chipProps}
            variant="light"
            aria-label={`Remove ${chip.label} Filter`}
            rightSection={<X size={iconSizes.sm} />}
            onClick={chip.remove}
          >
            {chip.label}
          </Button>
        ),
      )}
      {children}
      {onClear && chips.length > 1 && (
        <Button {...chipProps} variant="subtle" color="gray" onClick={onClear}>
          Clear Filters
        </Button>
      )}
    </Group>
  );
  return wrap ? (
    contents
  ) : (
    <Scroller className={classes.chips} edgeGradientColor="transparent" controlSize={28}>
      {contents}
    </Scroller>
  );
}

/** A chip whose popup changes its choice in place; Clear removes it, as its own ✕ does. */
function ChoiceChip({
  chip,
  choice,
}: {
  chip: FilterChip;
  choice: NonNullable<FilterChip["choice"]>;
}) {
  const [opened, setOpened] = useState(false);
  return (
    <Button.Group>
      <ChipPopup
        title={choice.label}
        floating
        position="bottom-start"
        opened={opened}
        onOpenedChange={setOpened}
        onClear={chip.remove}
        target={
          <Button
            {...chipProps}
            variant="light"
            aria-expanded={opened}
            rightSection={<ChevronDown size={iconSizes.sm} />}
            onClick={() => setOpened(!opened)}
          >
            {chip.label}
          </Button>
        }
      >
        <SegmentedControl
          aria-label={choice.label}
          size="xs"
          value={choice.value}
          onChange={choice.onChange}
          data={choice.options}
        />
      </ChipPopup>
      <Button
        {...chipProps}
        variant="light"
        aria-label={`Remove ${chip.label} Filter`}
        onClick={chip.remove}
      >
        <X size={iconSizes.sm} />
      </Button>
    </Button.Group>
  );
}
