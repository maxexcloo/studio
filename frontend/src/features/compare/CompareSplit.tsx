import { ActionIcon, Group, Select, SimpleGrid, Tooltip, UnstyledButton } from "@mantine/core";
import { Check } from "lucide-react";
import { Suspense } from "react";

import { LoadingState } from "../../ui/LoadingState";
import { MediaComparison } from "../gallery/lazyMedia";
import { mediaFile } from "../generation/composer/referenceMedia";
import { SideHeading } from "./SideHeading";
import type { ShownSide, Sides } from "./useComparisonSides";

import classes from "./ComparePage.module.css";

/**
 * Split: two finished images over each other in the shared comparison slider. With more than two,
 * each side has a picker (never the other side's image) and a check that selects it; with two,
 * their names select them.
 */
export function CompareSplit({ sides, winnerId }: { sides: Sides; winnerId?: number }) {
  if (!sides.pair) return null;
  const [first, second] = sides.pair;
  const picture = (side: ShownSide) => ({
    src: mediaFile(side.mediaId!),
    label: side.label,
    alt: side.label,
  });
  return (
    <>
      <div className={classes.split}>
        <Suspense fallback={<LoadingState label="Loading Comparison" fill />}>
          <MediaComparison
            key={`${first.key}-${second.key}`}
            first={picture(first)}
            second={picture(second)}
            width={second.item?.width}
            height={second.item?.height}
            inPage
            captions={false}
          />
        </Suspense>
      </div>
      <SimpleGrid cols={2} spacing="xs" className={classes.splitChoices}>
        {[first, second].map((side, place) => {
          const name = place === 0 ? "First Variant" : "Second Variant";
          const other = place === 0 ? second : first;
          const pressed = sides.active === side.index;
          const select = {
            "aria-pressed": pressed,
            "aria-label": `Show ${side.label}`,
            onClick: () => sides.select(side.index),
          };
          return sides.images.length > 2 ? (
            <Group key={name} gap={4} wrap="nowrap" miw={0}>
              <Select
                aria-label={name}
                flex={1}
                miw={0}
                data={sides.images
                  .filter((each) => each !== other)
                  .map((each) => ({ value: each.key, label: each.label }))}
                value={side.key}
                allowDeselect={false}
                onChange={(key) => {
                  const chosen = sides.images.find((each) => each.key === key);
                  if (chosen)
                    sides.setPair(place === 0 ? [chosen, second] : [first, chosen], chosen);
                }}
              />
              <Tooltip label={select["aria-label"]}>
                <ActionIcon
                  {...select}
                  variant={pressed ? "light" : "subtle"}
                  color={pressed ? undefined : "gray"}
                >
                  <Check size={18} />
                </ActionIcon>
              </Tooltip>
            </Group>
          ) : (
            <UnstyledButton key={name} className={classes.splitSide} {...select}>
              <SideHeading side={side} winner={side.mediaId === winnerId} />
            </UnstyledButton>
          );
        })}
      </SimpleGrid>
    </>
  );
}
