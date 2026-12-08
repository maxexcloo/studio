import { ActionIcon, Button, Menu } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { Fragment } from "react";

import { iconSizes, menuWidth } from "../theme";
import { icons } from "./icons";
import { ChosenMark } from "./NameWithFlags";
import { PopupTooltip } from "./PopupTooltip";
import { usePhone } from "./usePhone";

export const nameSortLabels = {
  "name-asc": "Name A–Z",
  "name-desc": "Name Z–A",
};

/** A sort menu's trigger: the chosen sort's name and ▾ on desktop, the sort icon alone on phones. */
export function SortButton({ label, shown }: { label: string; shown: string }) {
  const phone = usePhone();
  return phone ? (
    <ActionIcon variant="default" aria-label={label}>
      <icons.sort />
    </ActionIcon>
  ) : (
    <Button
      variant="default"
      size="sm"
      radius="xl"
      aria-label={label}
      rightSection={<ChevronDown size={iconSizes.sm} />}
    >
      {shown}
    </Button>
  );
}

export function SortMenu<Sort extends string>({
  label,
  groups,
  value,
  onChange,
  withinPortal = false,
}: {
  label: string;
  groups: readonly Partial<Record<Sort, string>>[];
  value: Sort;
  onChange: (sort: Sort) => void;
  withinPortal?: boolean;
}) {
  const selected = groups.find((group) => group[value])?.[value];
  return (
    <Menu position="bottom-end" width={menuWidth} withinPortal={withinPortal}>
      <PopupTooltip label={selected || label}>
        <Menu.Target>
          <SortButton label={label} shown={selected ?? ""} />
        </Menu.Target>
      </PopupTooltip>
      <Menu.Dropdown aria-label={label}>
        {groups.map((group, index) => {
          const choices = Object.entries(group) as [Sort, string][];
          return (
            <Fragment key={choices[0][0]}>
              {index > 0 && <Menu.Divider />}
              {choices.map(([sort, title]) => (
                <Menu.Item
                  key={sort}
                  renderRoot={(props) => <button {...props} role="menuitemradio" />}
                  aria-checked={sort === value}
                  rightSection={<ChosenMark chosen={sort === value} />}
                  onClick={() => onChange(sort)}
                >
                  {title}
                </Menu.Item>
              ))}
            </Fragment>
          );
        })}
      </Menu.Dropdown>
    </Menu>
  );
}
