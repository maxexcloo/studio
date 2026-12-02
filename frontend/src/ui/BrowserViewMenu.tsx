import { ActionIcon, Button, type FloatingPosition, Menu } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { Fragment } from "react";

import { menuWidth } from "../theme";
import { icons } from "./icons";
import { ChosenMark } from "./NameWithFlags";
import { PopupTooltip } from "./PopupTooltip";
import { usePhone } from "./usePhone";

/** How a browser's listing is sorted and the period it covers. */
export interface BrowserView {
  sort: string;
  period: string;
}
type Choice = { value: string; label: string };

/**
 * A browser listing's view: its sort, then for sorts over time (`timed`) its period. Named by the
 * view on desktop, or with `iconOnly` (and on phones) its icon and ▾.
 */
export function BrowserViewMenu({
  label,
  sorts,
  periods,
  timed,
  value,
  onChange,
  position = "top-end",
  iconOnly = false,
}: {
  label: string;
  sorts: Choice[];
  periods: Choice[];
  timed: (sort: string) => boolean;
  value: BrowserView;
  onChange: (view: BrowserView) => void;
  position?: FloatingPosition;
  iconOnly?: boolean;
}) {
  const phone = usePhone();
  const name = (choices: Choice[], chosen: string) =>
    choices.find((choice) => choice.value === chosen)?.label ?? chosen;
  const shown = [name(sorts, value.sort), timed(value.sort) && name(periods, value.period)]
    .filter(Boolean)
    .join(" · ");
  const groups = [
    { title: "Sort", choices: sorts, chosen: value.sort, key: "sort" as const },
    ...(timed(value.sort)
      ? [{ title: "Period", choices: periods, chosen: value.period, key: "period" as const }]
      : []),
  ];
  return (
    <Menu position={position} width={menuWidth}>
      <PopupTooltip label={`${label}: ${shown}`}>
        <Menu.Target>
          {iconOnly || phone ? (
            <ActionIcon variant="subtle" color="gray" aria-label={label} w="auto" px={4}>
              <icons.sort size={18} />
              <ChevronDown size={12} />
            </ActionIcon>
          ) : (
            <Button
              variant="subtle"
              color="gray"
              size="compact-sm"
              aria-label={label}
              leftSection={<icons.sort size={16} />}
              rightSection={<ChevronDown size={12} />}
            >
              {shown}
            </Button>
          )}
        </Menu.Target>
      </PopupTooltip>
      <Menu.Dropdown aria-label={label}>
        {groups.map(({ title, choices, chosen, key }, index) => (
          <Fragment key={key}>
            {index > 0 && <Menu.Divider />}
            <Menu.Label>{title}</Menu.Label>
            {choices.map((choice) => (
              <Menu.Item
                key={choice.value}
                renderRoot={(props) => <button {...props} role="menuitemradio" />}
                aria-checked={choice.value === chosen}
                rightSection={<ChosenMark chosen={choice.value === chosen} />}
                onClick={() => onChange({ ...value, [key]: choice.value })}
              >
                {choice.label}
              </Menu.Item>
            ))}
          </Fragment>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}
