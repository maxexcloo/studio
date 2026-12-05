import { Button, Group, Paper, Stack, Text, Tooltip, UnstyledButton } from "@mantine/core";
import { useQueries } from "@tanstack/react-query";
import { useState } from "react";
import { queries } from "studio-web";
import type { DreamProposal } from "studio-web/types";

import { icons } from "../../ui/icons";
import { useHold } from "../../ui/useHold";
import { useTouch } from "../../ui/usePhone";
import { useRemembered } from "../auth/useRemembered";
import { ViewerFrame } from "../gallery/lazyMedia";
import { useUpscaleShown } from "../gallery/upscale";
import { mediaPicture } from "../gallery/ViewerPicture";
import { BriefDiffs } from "./ProjectChanges";
import { type DreamProject, briefLabel, inputOf } from "./ProjectFields";
import { Thumbnail } from "./ResultGrid";

const kindIcons = { brief: icons.edit, pacing: icons.pacing, project: icons.project };
/** Pacing (pausing or more turns) has nothing to edit before accepting. */
export const editable = (proposal: DreamProposal) => proposal.kind !== "pacing";

/** The results that led Dream to the proposal, each opening a preview. */
function Evidence({ title, ids }: { title: string; ids: number[] }) {
  const [viewing, setViewing] = useState<string>();
  const [upscaleShown] = useUpscaleShown();
  const pictures = useQueries({ queries: ids.map((id) => queries.item(id)) }).flatMap(({ data }) =>
    data ? [mediaPicture(data, upscaleShown)] : [],
  );
  const current = pictures.find(({ id }) => id === viewing);
  return (
    <Group gap={6} role="group" aria-label={`${title} Evidence`}>
      {ids.map((id, index) => (
        <UnstyledButton
          key={id}
          aria-label={`Preview ${title} ${index + 1}`}
          w={56}
          h={56}
          style={{ flexShrink: 0, borderRadius: "var(--mantine-radius-md)", overflow: "hidden" }}
          onClick={() => setViewing(String(id))}
        >
          <Thumbnail media={id} title="" />
        </UnstyledButton>
      ))}
      {current && (
        <ViewerFrame
          bare
          item={current}
          items={pictures}
          navigate={(picture) => setViewing(picture.id)}
          close={() => setViewing(undefined)}
        />
      )}
    </Group>
  );
}

/**
 * A proposal: what it changes and why, the results behind it, and Edit, Decline (holding asks for
 * a reason) and Accept.
 */
export function InboxProposal({
  proposal,
  project,
  accepting,
  declining,
  onAccept,
  onEdit,
  onDecline,
  onReason,
}: {
  proposal: DreamProposal;
  project?: DreamProject;
  accepting: boolean;
  declining: boolean;
  onAccept: () => void;
  onEdit: () => void;
  onDecline: () => void;
  onReason: () => void;
}) {
  const Icon = kindIcons[proposal.kind as keyof typeof kindIcons] ?? icons.project;
  // Touch screens have no tooltips, so they say once, until the first Decline, that holding asks why.
  const touch = useTouch();
  const [declineHinted, setDeclineHinted] = useRemembered("project-decline-hint", false);
  const { consumeClick, ...hold } = useHold(String(proposal.id), () => {
    setDeclineHinted(true);
    onReason();
  });
  const { draft } = proposal;
  return (
    <Paper withBorder p="md" radius="md" component="article" aria-label={proposal.title}>
      <Stack gap="xs">
        <Group gap="xs" wrap="nowrap" align="flex-start">
          <Icon
            size={18}
            aria-hidden
            style={{ flexShrink: 0, marginTop: 2, color: "var(--mantine-color-dimmed)" }}
          />
          <Stack gap={2} flex={1} miw={0}>
            <Text size="sm" fw={600}>
              {proposal.title}
            </Text>
            {proposal.why && (
              <Text size="sm" c="dimmed">
                {proposal.why}
              </Text>
            )}
          </Stack>
        </Group>
        {proposal.kind === "brief" && project && (
          <BriefDiffs before={inputOf(project)} after={draft} />
        )}
        {proposal.kind === "project" &&
          (["description", "styles"] as const).map(
            (key) =>
              draft.brief[key] && (
                <Text key={key} size="sm">
                  <Text span c="dimmed" size="sm">
                    {briefLabel(key)}:{" "}
                  </Text>
                  {draft.brief[key]}
                </Text>
              ),
          )}
        {proposal.evidence?.length ? (
          <Evidence title={proposal.title} ids={proposal.evidence} />
        ) : null}
        <Group gap="xs" justify="flex-end">
          {editable(proposal) && (
            <Button
              size="compact-sm"
              variant="subtle"
              disabled={accepting || declining}
              onClick={onEdit}
            >
              Edit
            </Button>
          )}
          <Tooltip label="Hold to Add a Reason">
            <Button
              size="compact-sm"
              variant="subtle"
              color="gray"
              aria-description="Hold to Add a Reason"
              aria-keyshortcuts="Shift+F10"
              disabled={accepting}
              loading={declining}
              {...hold}
              onClick={(event) => {
                if (consumeClick(event)) return;
                setDeclineHinted(true);
                onDecline();
              }}
            >
              Decline
            </Button>
          </Tooltip>
          <Button
            size="compact-sm"
            variant="default"
            disabled={declining}
            loading={accepting}
            onClick={onAccept}
          >
            Accept
          </Button>
        </Group>
        {touch && !declineHinted && (
          <Text size="xs" c="dimmed" ta="right">
            Hold Decline to add a reason
          </Text>
        )}
      </Stack>
    </Paper>
  );
}
