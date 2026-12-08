import { Chip, Group, Input, Stack, Text } from "@mantine/core";
import { type ReactNode, useId, useState } from "react";

import { ChipPopup } from "./ChipPopup";
import { FilterButton } from "./FilterButton";
import { SearchInput } from "./SearchInput";
import { usePhone } from "./usePhone";

import classes from "./SectionToolbar.module.css";

const shownLimit = 60;

/**
 * One filter's choices, inline in a toolbar's Filter popover: All, then each option. A single
 * filter chooses exactly one, and All (`null`) filters nothing; `multiple` ones combine options,
 * and All (empty) is chosen while none are. A long list (`searchable`) gets a search and scrolls
 * inside its own area, listing only its first matches until searched. Options in order by `group` sit under its name.
 */
export function FilterChoices(
  props: {
    label: string;
    data: (
      | string
      | { value: string; label: string; description?: string; count?: number; group?: string }
    )[];
    searchable?: boolean;
    choiceLimit?: number;
  } & (
    | { multiple?: false; value: string | null; onChange: (value: string | null) => void }
    | { multiple: true; value: string[]; onChange: (value: string[]) => void }
  ),
) {
  const { label, data, searchable = data.length > 10, choiceLimit } = props;
  const name = useId();
  const atLimit = props.multiple && choiceLimit !== undefined && props.value.length >= choiceLimit;
  const [search, setSearch] = useState("");
  const options = data.map((option) =>
    typeof option === "string" ? { value: option, label: option } : option,
  );
  const matches = searchable
    ? options.filter((option) => option.label.toLowerCase().includes(search.trim().toLowerCase()))
    : options;
  // Thousands of chips take seconds to render on a phone, so a long list shows its first
  // matches and anything chosen; the search finds the rest.
  const chosen = new Set(props.multiple ? props.value : [props.value]);
  const shown = searchable
    ? matches.filter((option, index) => index < shownLimit || chosen.has(option.value))
    : matches;
  const hidden = matches.length - shown.length;
  const chip = (option: (typeof options)[number]) => (
    <Chip
      key={option.value}
      value={option.value}
      name={name}
      size="xs"
      variant="light"
      disabled={atLimit && props.multiple && !props.value.includes(option.value)}
      title={option.description}
    >
      {option.label}
      {option.count !== undefined && (
        <Text span size="xs" c="dimmed" ml="2xs">
          {option.count}
        </Text>
      )}
    </Chip>
  );
  // A group's name takes its own line before its first chip.
  const grouped = shown.flatMap((option, index) => [
    ...(option.group && option.group !== shown[index - 1]?.group
      ? [
          <Text key={`group:${option.group}`} size="xs" c="dimmed" w="100%">
            {option.group}
          </Text>,
        ]
      : []),
    chip(option),
  ]);
  const chips = (all: ReactNode, choices: ReactNode) => (
    <Group
      gap="xs"
      mt="2xs"
      role={props.multiple ? "group" : "radiogroup"}
      aria-label={label}
      className={searchable ? classes.longChoices : undefined}
    >
      {all}
      {choices}
      {searchable && !shown.length && (
        <Text size="xs" c="dimmed">
          No matches.
        </Text>
      )}
      {hidden > 0 && (
        <Text size="xs" c="dimmed" w="100%">
          {hidden.toLocaleString()} more. Search to find them.
        </Text>
      )}
    </Group>
  );
  return (
    <Input.Wrapper label={label} labelElement="div">
      {searchable && (
        <SearchInput
          mt="2xs"
          size="xs"
          aria-label={`Search ${label}`}
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
          onClear={() => setSearch("")}
        />
      )}
      {props.multiple ? (
        chips(
          <Chip
            checked={!props.value.length}
            size="xs"
            variant="light"
            onChange={() => props.onChange([])}
          >
            All
          </Chip>,
          <Chip.Group multiple value={props.value} onChange={props.onChange}>
            {grouped}
          </Chip.Group>,
        )
      ) : (
        <Chip.Group value={props.value ?? ""} onChange={(next) => props.onChange(next || null)}>
          {chips(
            <Chip name={name} value="" size="xs" variant="light">
              All
            </Chip>,
            grouped,
          )}
        </Chip.Group>
      )}
      {atLimit && (
        <Text size="xs" c="dimmed" mt="2xs" role="status">
          Up to {choiceLimit} choices. Remove one to choose another.
        </Text>
      )}
    </Input.Wrapper>
  );
}

/**
 * A toolbar's Filter button counts the active filters and opens the choices with Clear.
 */
export function FilterPopover({
  label,
  count,
  onClear,
  children,
}: {
  label: string;
  count: number;
  onClear?: () => void;
  children: ReactNode;
}) {
  const phone = usePhone();
  const [filtering, setFiltering] = useState(false);
  return (
    <ChipPopup
      title={label}
      floating
      tooltip={phone}
      opened={filtering}
      onOpenedChange={setFiltering}
      position="bottom-end"
      onClear={onClear}
      clearDisabled={!count}
      target={
        <FilterButton
          label={label}
          count={count}
          opened={filtering}
          onClick={() => setFiltering(!filtering)}
        />
      }
    >
      {filtering && <Stack gap="sm">{children}</Stack>}
    </ChipPopup>
  );
}
