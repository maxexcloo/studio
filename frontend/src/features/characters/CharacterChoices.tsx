import { Alert, ScrollArea, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";

import {
  characterProfiles,
  characterViewLabels,
  characterViews,
  keepsIdentity,
} from "../../../../shared/characters";
import type { Models, Profile, ReferenceAsset } from "../../types";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { plural } from "../../ui/plural";
import { modelsQuery } from "../generation/GenerationProvider";
import { profileName } from "../generation/payload";
import { PickerGrid, PickerTile } from "../generation/Picker";
import { type CardSort, listedCards } from "./cardListing";
import { type CardParts, removeCharacter } from "./cardParts";
import { CharacterMenu, useCharacterDialogs } from "./CharacterDialogs";
import { useCharacterPlacement } from "./CharacterPlacement";
import { type CharacterCard, characterApplied, charactersQuery } from "./queries";

const sheetStatus = { making: "Making Sheet", done: "Sheet", failed: "Sheet Failed" };

/** A card's images, or its portrait while it is made, and its sheet. */
export function characterDetail(card: CharacterCard) {
  const count = card.references.length;
  return [
    count
      ? plural(count, "image")
      : card.portrait?.status === "making"
        ? "Making Portrait"
        : card.portrait
          ? "Portrait Failed"
          : "No images",
    card.sheet && sheetStatus[card.sheet.status],
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The model a character moves an img2img-only image draft to: the best that edits with references. */
export function characterEditor(profile: Profile | undefined, models: Models | undefined) {
  if (profile?.kind !== "image" || keepsIdentity(profile)) return undefined;
  return characterProfiles(
    (models?.profiles || []).filter((item) => item.kind === "image" && item.ready !== false),
    [models?.defaults?.imageModel],
  )[0];
}

/**
 * The References sheet's Characters tab: the account's cards and New Character. Picking a card
 * places its first image and leads the prompt with it; picking it again takes both out. Where the
 * sheet may change the model (`switchable`, the composer's draft), a card picked on an img2img-only
 * image model moves to the best one that edits with references, given back as `profile`.
 * `onLayer` hears when a dialog opens over the sheet, which then lets it own focus.
 */
export function CharacterChoices({
  query,
  sort,
  references,
  prompt,
  parts,
  profile,
  switchable = false,
  onChange,
  onLayer,
}: {
  query: string;
  sort: CardSort;
  references: ReferenceAsset[];
  prompt: string;
  parts?: CardParts;
  profile?: Profile;
  switchable?: boolean;
  onChange: (next: {
    references: ReferenceAsset[];
    prompt: string;
    cardParts?: CardParts;
    profile?: Profile;
  }) => void;
  onLayer: (open: boolean) => void;
}) {
  const characters = useQuery(charactersQuery);
  const models = useQuery(modelsQuery);
  const editor = switchable ? characterEditor(profile, models.data) : undefined;
  const dialogs = useCharacterDialogs(onLayer);
  const placement = useCharacterPlacement(onLayer);
  const choose = (card: CharacterCard, review = false) =>
    placement.choose(
      {
        card,
        context: { references, prompt, parts, profile, editor },
        apply: onChange,
      },
      review,
    );
  const cards = listedCards(characters.data, query, sort);
  if (characters.isPending) return <LoadingState fill label="Loading Characters" />;
  if (characters.error) return <Alert color="red">{characters.error.message}</Alert>;
  return (
    <Stack gap="xs" flex={1} mih={0}>
      {!editor && profile && !keepsIdentity(profile) && cards.length > 0 && (
        <Text size="xs" c="dimmed">
          {`${profileName(profile)} keeps a reference's pose and layout. For new scenes, choose a model that edits with references.`}
        </Text>
      )}
      <ScrollArea.Autosize style={{ flex: 1, minHeight: 0 }}>
        <PickerGrid label="Character Choices">
          <PickerTile
            label="New Character"
            title="New Character"
            placeholder={icons.add}
            onToggle={() => dialogs.edit()}
          />
          {cards.map((card) => {
            const applied = characterApplied(card, references, prompt, parts);
            const selected = applied ? parts?.[card.id]?.selectedReferenceId : undefined;
            const index = Math.max(
              0,
              card.references.findIndex((image) => image.id === selected),
            );
            const reference = card.references[index];
            const view =
              reference && characterViews.find((role) => card.views?.[role] === reference.id);
            return (
              <PickerTile
                key={card.id}
                label={`${applied ? "Remove" : "Use"} character: ${card.name}`}
                title={card.name}
                detail={
                  view
                    ? `Reference: ${characterViewLabels[view]}`
                    : index
                      ? `Alternate Reference ${index}`
                      : characterDetail(card)
                }
                selected={applied}
                disabled={!card.references.length}
                image={reference?.thumbnailUrl || reference?.url}
                placeholder={card.references.length ? undefined : icons.character}
                onToggle={() => {
                  if (applied) return onChange(removeCharacter(card, references, prompt, parts));
                  choose(card);
                }}
                action={
                  <CharacterMenu
                    card={card}
                    withinPortal={false}
                    onEdit={() => dialogs.edit(card)}
                    onSheet={() => dialogs.sheet(card)}
                    onReference={card.references.length > 1 ? () => choose(card, true) : undefined}
                    onFaceCheck={() => dialogs.faceCheck(card)}
                    onDelete={() => dialogs.remove(card)}
                  />
                }
              />
            );
          })}
        </PickerGrid>
      </ScrollArea.Autosize>
      {dialogs.dialogs}
      {placement.dialog}
    </Stack>
  );
}
