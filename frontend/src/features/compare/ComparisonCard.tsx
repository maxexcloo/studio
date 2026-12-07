import { ActionIcon, AspectRatio, Center, Menu, UnstyledButton } from "@mantine/core";
import type { Ref } from "react";

import { iconSizes, menuWidth } from "../../theme";
import { ActionMenuItems, useActionMenuBounds } from "../../ui/ActionMenu";
import type { ActionGroups } from "../../ui/actions";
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
 * variants and rating, and ⋯ (or right-click, the Menu key or a hold) opens its actions. A Dream
 * comparison waiting for a verdict has no `menu`: its caption names its sides instead.
 */
export function ComparisonCard({
  comparison,
  opener,
  menu,
  onOpen,
}: {
  comparison: Comparison;
  opener?: Ref<HTMLButtonElement>;
  menu?: { opened: boolean; onOpenedChange: (opened: boolean) => void; groups: ActionGroups };
  onOpen: () => void;
}) {
  const title = titleOf(comparison);
  const { cover, companion } = coverOf(comparison);
  const bounds = useActionMenuBounds(Boolean(menu?.opened));
  const state = states[comparison.status];
  return (
    <CollectionCard
      title={title}
      details={[
        menu
          ? [summaryOf(comparison), state].filter(Boolean).join(" · ")
          : (comparison.variants ?? []).map((variant) => variant.label).join(" · "),
      ]}
      trailing={menu && <ComparisonRating comparison={comparison} />}
      cover={
        <div
          className={classes.cover}
          onContextMenu={(event) => {
            if (!menu) return;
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
              if (!menu) return;
              if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
              event.preventDefault();
              menu.onOpenedChange(true);
            }}
          >
            <AspectRatio ratio={4 / 3}>
              {cover === undefined ? (
                <Center c="dimmed">
                  <icons.compare size={iconSizes.xl} />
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
          {menu && (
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
                      size="md"
                    >
                      <icons.more size={iconSizes.md} />
                    </ActionIcon>
                  </Menu.Target>
                </PopupTooltip>
                <Menu.Dropdown>
                  {menu.opened && <ActionMenuItems groups={menu.groups} />}
                </Menu.Dropdown>
              </Menu>
            </div>
          )}
        </div>
      }
    />
  );
}
