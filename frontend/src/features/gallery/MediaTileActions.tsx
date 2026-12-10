import { ActionIcon, Group, Menu, Tooltip } from "@mantine/core";
import { type ReactElement, Suspense, useState } from "react";
import type { StoreMedia } from "studio-web/types";

import { iconSizes, menuWidth } from "../../theme";
import { useActionMenuBounds } from "../../ui/ActionMenu";
import { icons } from "../../ui/icons";
import { lazyLoaded } from "../../ui/lazyLoaded";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { ratingLabel } from "./itemActions";
import { itemTitle } from "./itemLabels";
import type { ItemDialogs } from "./MediaActionsDialogs";
import type { Rating } from "./rate";
import { versionPendingReason } from "./versionPending";

import classes from "./MediaTileActions.module.css";

/** The item's actions load with its first menu; a tile preloads them as a pointer or focus nears. */
const [MediaActionMenu, preloadMediaActions] = lazyLoaded(() =>
  import("./MediaActions").then((module) => module.MediaActionMenu),
);
export { preloadMediaActions };

/** A tooltip once the pointer has been over the tile; a tile nobody hovers mounts none. */
function Tip({ children, label, on }: { children: ReactElement; label: string; on: boolean }) {
  return on ? <Tooltip label={label}>{children}</Tooltip> : children;
}

/** The ⋯ menu, which mounts only for a tile whose menu has opened. */
function TileMenu({
  button,
  dialogs,
  item,
  onOpenedChange,
  onSelect,
  opened,
  tips,
}: {
  button: ReactElement;
  dialogs: ItemDialogs;
  item: StoreMedia;
  onOpenedChange: (opened: boolean) => void;
  onSelect?: () => void;
  opened: boolean;
  tips: boolean;
}) {
  const menuBounds = useActionMenuBounds(opened);
  return (
    <Menu
      {...menuBounds}
      opened={opened}
      onChange={onOpenedChange}
      position="bottom-end"
      width={menuWidth}
    >
      <PopupTooltip label="Actions" disabled={!tips}>
        <Menu.Target>{button}</Menu.Target>
      </PopupTooltip>
      <Menu.Dropdown>
        {opened && (
          <Suspense fallback={null}>
            <MediaActionMenu item={item} titleNotes dialogs={dialogs} onSelect={onSelect} />
          </Suspense>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}

/** Like and Dislike over a media tile, and its ⋯ menu of the item's actions. */
export function MediaTileActions({
  item,
  opened,
  onOpenedChange,
  onSelect,
  rate,
  hideMore,
  held = false,
  tips = false,
  dialogs,
  name = itemTitle(item),
}: {
  item: StoreMedia;
  opened: boolean;
  onOpenedChange: (opened: boolean) => void;
  /** Starts the gallery's selection with this item; absent where nothing selects. */
  onSelect?: () => void;
  /** The gallery's one rating action, shared by its tiles. */
  rate: (item: StoreMedia, rating: Rating) => void;
  /** Hides ⋯ for a tile whose menu opens by holding; the hidden button still anchors it. */
  hideMore: boolean;
  /** A new version of the item is being made, so its verdicts wait. */
  held?: boolean;
  /** The pointer has been over the tile, so its controls get tooltips. */
  tips?: boolean;
  /** The gallery's one set of item dialogs, which outlive the closing menu. */
  dialogs: ItemDialogs;
  /** What the controls' names call the item, where its title alone is ambiguous. */
  name?: string;
}) {
  // Once opened, the menu stays mounted so it closes as it opened.
  const [menu, setMenu] = useState(opened);
  if (opened && !menu) setMenu(true);
  const more = (
    <ActionIcon
      className={`${classes.control} ${classes.more}`}
      data-hidden={hideMore || undefined}
      aria-label={`Actions for ${name}`}
      variant="default"
      size="md"
      onClick={menu ? undefined : () => onOpenedChange(true)}
    >
      <icons.more size={iconSizes.md} />
    </ActionIcon>
  );
  return (
    <Group
      className={classes.actions}
      data-opened={opened || undefined}
      gap="2xs"
      justify="flex-end"
      align="flex-start"
      wrap="nowrap"
      role="group"
      aria-label={`Actions for ${name}`}
    >
      {!item.deletedAt && (
        <Group className={classes.ratings} data-tile-ratings gap="2xs" wrap="nowrap">
          {(
            [
              ["like", "star"],
              ["dislike", "hide"],
            ] as const
          ).map(([id, verdict]) => {
            const pressed = item.verdict === verdict;
            const Icon = icons[id];
            const label = ratingLabel(id);
            return (
              <Tip key={id} label={held ? versionPendingReason : label} on={tips}>
                <ActionIcon
                  className={classes.control}
                  aria-label={`${label} ${name}`}
                  aria-pressed={pressed}
                  aria-description={held ? versionPendingReason : undefined}
                  disabled={held}
                  variant="default"
                  size="md"
                  data-touch-target
                  onClick={() => rate(item, verdict)}
                >
                  <Icon size={iconSizes.md} fill={pressed ? "currentColor" : "none"} />
                </ActionIcon>
              </Tip>
            );
          })}
        </Group>
      )}
      {menu ? (
        <TileMenu
          button={more}
          dialogs={dialogs}
          item={item}
          onOpenedChange={onOpenedChange}
          onSelect={onSelect}
          opened={opened}
          tips={tips}
        />
      ) : (
        <Tip label="Actions" on={tips}>
          {more}
        </Tip>
      )}
    </Group>
  );
}
