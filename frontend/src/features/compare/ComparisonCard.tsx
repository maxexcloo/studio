import { ActionIcon, AspectRatio, Center, Menu, UnstyledButton } from "@mantine/core";
import type { Ref } from "react";

import { menuWidth } from "../../theme";
import { type ActionGroups, ActionMenuItems, useActionMenuBounds } from "../../ui/ActionBar";
import { icons } from "../../ui/icons";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { CollectionCard } from "../gallery/CollectionCard";
import { mediaThumb } from "../generation/composer/referenceMedia";
import { ComparisonRating } from "./ComparisonRating";
import { type Comparison, summaryOf, titleOf } from "./comparisons";

import tileClasses from "../gallery/MediaTileActions.module.css";
import classes from "./ComparisonList.module.css";

/** The winner's media, else the first variant's, with the next side's beside it. */
function coverOf(comparison: Comparison) {
  const media = (comparison.variants ?? []).flatMap((variant) => variant.mediaIds ?? []);
  const cover = media.find((id) => id === comparison.winnerId) ?? media[0];
  return { cover, companion: media.find((id) => id !== cover) };
}

const states: Record<string, string> = { failed: "Failed", running: "Running" };

/**
 * A comparison's card: its cover pairs two sides, opening it; the caption names it with its
 * variants and rating, and ⋯ (or right-click, the Menu key or a hold) opens its actions.
 */
export function ComparisonCard({
  comparison,
  opener,
  menu,
  onOpen,
}: {
  comparison: Comparison;
  opener?: Ref<HTMLButtonElement>;
  menu: { opened: boolean; onOpenedChange: (opened: boolean) => void; groups: ActionGroups };
  onOpen: () => void;
}) {
  const title = titleOf(comparison);
  const { cover, companion } = coverOf(comparison);
  const bounds = useActionMenuBounds(menu.opened);
  const state = states[comparison.status];
  return (
    <CollectionCard
      title={title}
      details={[[summaryOf(comparison), state].filter(Boolean).join(" · ")]}
      trailing={<ComparisonRating comparison={comparison} />}
      cover={
        <div
          className={classes.cover}
          onContextMenu={(event) => {
            event.preventDefault();
            menu.onOpenedChange(true);
          }}
        >
          <UnstyledButton
            ref={opener}
            className={classes.open}
            data-media-id={`c${comparison.id}`}
            data-hold-id={comparison.id}
            aria-label={`Open Comparison: ${title}`}
            onClick={onOpen}
            onKeyDown={(event) => {
              if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
              event.preventDefault();
              menu.onOpenedChange(true);
            }}
          >
            <AspectRatio ratio={4 / 3}>
              {cover === undefined ? (
                <Center c="dimmed">
                  <icons.compare size={24} />
                </Center>
              ) : (
                <div className={classes.pair} data-paired={companion !== undefined || undefined}>
                  {[cover, companion].map(
                    (id) =>
                      id !== undefined && (
                        <img
                          key={id}
                          src={mediaThumb(id)}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          draggable={false}
                        />
                      ),
                  )}
                </div>
              )}
            </AspectRatio>
          </UnstyledButton>
          <div className={tileClasses.actions} data-opened={menu.opened || undefined}>
            <Menu
              {...bounds}
              opened={menu.opened}
              onChange={menu.onOpenedChange}
              position="bottom-end"
              width={menuWidth}
            >
              <PopupTooltip label="Actions">
                <Menu.Target>
                  <ActionIcon
                    className={`${tileClasses.control} ${tileClasses.more} ${classes.more}`}
                    aria-label={`Actions for ${title}`}
                    variant="default"
                    size={28}
                  >
                    <icons.more size={16} />
                  </ActionIcon>
                </Menu.Target>
              </PopupTooltip>
              <Menu.Dropdown>
                {menu.opened && <ActionMenuItems groups={menu.groups} />}
              </Menu.Dropdown>
            </Menu>
          </div>
        </div>
      }
    />
  );
}
