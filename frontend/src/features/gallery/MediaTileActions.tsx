import { ActionIcon, Group, Menu, Tooltip } from "@mantine/core";
import { Suspense } from "react";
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
import { useVersionPending, versionPendingReason } from "./versionPending";

import classes from "./MediaTileActions.module.css";

/** The item's actions load with its first menu; a tile preloads them as a pointer or focus nears. */
const [MediaActionMenu, preloadMediaActions] = lazyLoaded(() =>
  import("./MediaActions").then((module) => module.MediaActionMenu),
);
export { preloadMediaActions };

/** Like and Dislike over a media tile, and its ⋯ menu of the item's actions. */
export function MediaTileActions({
  item,
  opened,
  onOpenedChange,
  onSelect,
  rate,
  hideMore,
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
  /** The gallery's one set of item dialogs, which outlive the closing menu. */
  dialogs: ItemDialogs;
  /** What the controls' names call the item, where its title alone is ambiguous. */
  name?: string;
}) {
  const menuBounds = useActionMenuBounds(opened);
  const held = useVersionPending(item.id);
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
          {(["like", "dislike"] as const).map((id) => {
            const pressed = item.verdict === id;
            const Icon = icons[id];
            const label = ratingLabel(id);
            return (
              <Tooltip key={id} label={held ? versionPendingReason : label}>
                <ActionIcon
                  className={classes.control}
                  aria-label={`${label} ${name}`}
                  aria-pressed={pressed}
                  aria-description={held ? versionPendingReason : undefined}
                  disabled={held}
                  variant="default"
                  size="md"
                  data-touch-target
                  onClick={() => rate(item, id)}
                >
                  <Icon size={iconSizes.md} fill={pressed ? "currentColor" : "none"} />
                </ActionIcon>
              </Tooltip>
            );
          })}
        </Group>
      )}
      <Menu
        {...menuBounds}
        opened={opened}
        onChange={onOpenedChange}
        position="bottom-end"
        width={menuWidth}
      >
        <PopupTooltip label="Actions">
          <Menu.Target>
            <ActionIcon
              className={`${classes.control} ${classes.more}`}
              data-hidden={hideMore || undefined}
              aria-label={`Actions for ${name}`}
              variant="default"
              size="md"
            >
              <icons.more size={iconSizes.md} />
            </ActionIcon>
          </Menu.Target>
        </PopupTooltip>
        <Menu.Dropdown>
          {opened && (
            <Suspense fallback={null}>
              <MediaActionMenu item={item} titleNotes dialogs={dialogs} onSelect={onSelect} />
            </Suspense>
          )}
        </Menu.Dropdown>
      </Menu>
    </Group>
  );
}
