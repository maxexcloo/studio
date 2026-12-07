import { ActionIcon, Button, Menu, Tooltip } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { Navigate, useParams } from "react-router";
import { dreamQueries } from "studio-web";
import type { DreamCard, DreamFeedbackInput } from "studio-web/types";

import { iconSizes } from "../../theme";
import { ActionMenuItems } from "../../ui/ActionMenu";
import { icons } from "../../ui/icons";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { usePhone } from "../../ui/usePhone";
import { CompareHeader } from "./CompareHeader";
import { CompareWorkspace } from "./CompareWorkspace";
import {
  comparisonsPath,
  dreamComparison,
  dreamComparisonPath,
  useJudgeComparison,
  waitingComparisons,
} from "./dreamComparisons";
import { type ShownSide, useComparisonSides } from "./useComparisonSides";

/** Neither's reasons: a plain Neither dislikes every side; the others teach without disliking. */
const neither = [
  { reason: undefined, label: "Neither", description: "Dislike Every Side" },
  { reason: "similar", label: "Too Similar", description: "No Difference Worth Judging" },
  { reason: "glitch", label: "Glitch", description: "Something Went Wrong" },
] as const;

/** A Dream comparison waiting for a verdict, `/compare/dream/:id`; judged ones move on. */
export function DreamComparisonPage() {
  const id = Number(useParams().id);
  const waiting = useQuery(dreamQueries.comparisons("image"));
  // Here rather than per comparison, so a verdict's Undo outlives the comparison it judged.
  const judge = useJudgeComparison();
  if (waiting.isPending) return <LoadingState fill label="Loading Comparison" />;
  if (waiting.isError)
    return <LoadFailed error={waiting.error}>Couldn't load the comparison.</LoadFailed>;
  const cards = waitingComparisons(waiting.data);
  const card = cards.find((each) => each.id === id);
  if (!card)
    return <Navigate to={cards[0] ? dreamComparisonPath(cards[0].id) : comparisonsPath} replace />;
  return (
    <Judging
      key={id}
      card={card}
      judge={(body, done) =>
        judge(
          card,
          cards.find((each) => each.id !== id),
          body,
          done,
        )
      }
    />
  );
}

/**
 * Pick keeps the selected side as the winner, Like keeps and likes it, Tie keeps every side
 * without a preference, and Neither ▾ passes them all. Each moves on to the next comparison.
 */
function Judging({
  card,
  judge: send,
}: {
  card: DreamCard;
  judge: (body: DreamFeedbackInput, done: string) => void;
}) {
  const phone = usePhone();
  const sides = useComparisonSides(dreamComparison(card), phone);
  const side = sides.sides[sides.active];
  const media = sides.sides.flatMap((each) => (each.mediaId === undefined ? [] : [each.mediaId]));
  const pick = (index: number) => {
    const chosen: ShownSide | undefined = sides.sides[index];
    if (chosen?.mediaId === undefined) return;
    sides.select(index);
    send({ action: "winner", winnerId: chosen.mediaId }, `Picked ${chosen.label}`);
  };
  const like = () =>
    side?.mediaId !== undefined &&
    send(
      {
        action: "members",
        members: Object.fromEntries(media.map((id) => [id, id === side.mediaId ? "like" : "pass"])),
      },
      `Liked ${side.label}`,
    );
  const size = phone ? undefined : "sm";
  const verdicts = (
    <>
      <Menu position="top">
        <PopupTooltip label="Discard Every Side">
          <Menu.Target>
            <Button
              variant="default"
              size="sm"
              px={phone ? "xs" : undefined}
              rightSection={<ChevronDown size={iconSizes.sm} />}
            >
              Neither
            </Button>
          </Menu.Target>
        </PopupTooltip>
        <Menu.Dropdown>
          <ActionMenuItems
            groups={[
              neither.map(({ reason, label, description }) => ({
                id: label,
                label,
                description,
                onClick: () => send({ action: "neither", ...(reason && { reason }) }, label),
              })),
            ]}
          />
        </Menu.Dropdown>
      </Menu>
      <Tooltip label="Keep Every Side Without a Preference">
        <Button
          variant="default"
          size="sm"
          px={phone ? "xs" : undefined}
          onClick={() => send({ action: "tie" }, "Tie")}
        >
          Tie
        </Button>
      </Tooltip>
      <Tooltip label={side ? `Like ${side.label}` : "Like"}>
        <ActionIcon
          variant="default"
          size={size}
          aria-label="Like"
          aria-description={side?.label}
          disabled={side?.item === undefined}
          onClick={like}
        >
          <icons.like size={iconSizes.md} />
        </ActionIcon>
      </Tooltip>
    </>
  );
  return (
    <CompareWorkspace
      sides={sides}
      header={(shortcuts) => (
        <CompareHeader
          title={card.question || "Which Is Better?"}
          summary={`From Dream · ${card.prompt}`}
          shortcuts={shortcuts}
          sides={sides}
        />
      )}
      pick={pick}
      verdicts={verdicts}
    />
  );
}
