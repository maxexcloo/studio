import { Anchor, Button, Stack, Text } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Link } from "react-router";
import { api } from "studio-web";

import { followed, viewerPath } from "../gallery/viewerLink";
import { useModelName } from "../generation/composer/models";
import { CustomDialog } from "../generation/CustomDialog";
import { type DreamCard, choiceOf, inputsOf, sourceLabels } from "./cards";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Text size="xs">
      <Text span inherit fw={600}>
        {label}:
      </Text>{" "}
      {children}
    </Text>
  );
}

/** The card's own notes, which Dream reads with its other signals. */
function CardNotes({ card }: { card: DreamCard }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const save = useMutation({
    mutationFn: (text: string) =>
      api.request("PUT /api/plugins/dream/cards/{id}/notes", {
        body: { text },
        params: { id: String(card.id) },
      }),
  });
  return (
    <>
      {card.notes && <Row label="Notes">{card.notes}</Row>}
      <Button
        size="compact-xs"
        variant="subtle"
        disabled={save.isPending}
        onClick={() => {
          setDraft(card.notes ?? "");
          setEditing(true);
        }}
      >
        {card.notes ? "Edit Notes" : "Add Notes"}
      </Button>
      <CustomDialog
        opened={editing}
        title="Card Notes"
        action="Save"
        label="Notes"
        placeholder="What Dream should remember about this card"
        draft={{ value: draft, onChange: setDraft }}
        onClose={() => setEditing(false)}
        onSend={(text) => save.mutate(text.trim())}
      />
    </>
  );
}

/**
 * Details › Why Dream Made This: where the idea came from and what fed it, as recorded when it was
 * made, Dream's own review of the result shown, and the card's notes.
 */
export function DreamWhy({ card, media }: { card: DreamCard; media?: number }) {
  const modelName = useModelName();
  const inputs = inputsOf(card);
  const member = media === undefined ? undefined : choiceOf(card, media);
  const score = member?.reviewScore ?? card.reviewScore;
  const note = member?.reviewNote || card.reviewNote;
  const sourceLink = inputs.sourceMedia
    ? {
        to: viewerPath({
          id: String(inputs.sourceMedia),
          type: card.source === "remaster" || card.source === "extend" ? "video" : "image",
        }),
        label: "View Source",
      }
    : card.projectId
      ? { to: `/dream/projects/${card.projectId}`, label: "View Project" }
      : card.source === "taste" || card.source === "explore"
        ? { to: "/settings#taste", label: "View Taste" }
        : null;
  const model = (
    inputs.model ? [inputs.model] : [...new Set((card.jobs ?? []).map((job) => job.model))]
  )
    .map(modelName)
    .join(", ");
  return (
    <Stack gap={4}>
      <Text size="sm" fw={600}>
        Why Dream Made This
      </Text>
      <Row label="Source">
        {sourceLabels[card.source] ?? card.source}
        {sourceLink && (
          <>
            {" · "}
            <Anchor component={Link} to={sourceLink.to} state={followed} inherit>
              {sourceLink.label}
            </Anchor>
          </>
        )}
      </Row>
      {card.question && <Text size="sm">{card.question}</Text>}
      {card.reason && (
        <Text size="sm" c="dimmed">
          {card.reason}
        </Text>
      )}
      {inputs.project && <Row label="Project">{inputs.project}</Row>}
      {inputs.person && <Row label="Person">{inputs.person}</Row>}
      {inputs.likes?.length ? <Row label="Drawn From">{inputs.likes.join(" · ")}</Row> : null}
      {inputs.styles && <Row label="Styles">{inputs.styles}</Row>}
      {model && <Row label="Model">{model}</Row>}
      {score !== undefined && (
        <Row label="Dream’s Review">{[`${score}/10`, note].filter(Boolean).join(" · ")}</Row>
      )}
      <CardNotes card={card} />
    </Stack>
  );
}
