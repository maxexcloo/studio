import { Alert, ScrollArea, Stack } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";

import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { PickerGrid, PickerTile } from "../generation/Picker";
import { CardMenu } from "./CardActions";
import { type CardSort, listedCards } from "./cardListing";
import {
  type CardParts,
  promptCardApplied,
  rememberCard,
  removeCard,
  withPromptCard,
} from "./cardParts";
import { promptCardText, usePromptCardDialogs } from "./PromptCardDialogs";
import { type PromptCard, type PromptCardKind, promptCardsQuery } from "./queries";

/**
 * The References sheet's Outfits and Scenes tabs. Picking a card puts its sentence in the prompt
 * after a character's lead, an outfit before a scene (shared/characters.ts composePrompt), swapping
 * out the kind's other card; picking it again takes it out. `onLayer` hears when a dialog opens.
 */
export function PromptCardChoices({
  kind,
  query,
  sort,
  prompt,
  parts,
  onChange,
  onLayer,
}: {
  kind: PromptCardKind;
  query: string;
  sort: CardSort;
  prompt: string;
  parts?: CardParts;
  onChange: (prompt: string, parts: CardParts) => void;
  onLayer: (open: boolean) => void;
}) {
  const { noun } = promptCardText[kind];
  const listing = useQuery(promptCardsQuery(kind));
  const dialogs = usePromptCardDialogs(kind, onLayer);
  const cards = listedCards(listing.data, query, sort);
  if (listing.isPending) return <LoadingState fill label={`Loading ${noun}s`} />;
  if (listing.error) return <Alert color="red">{listing.error.message}</Alert>;
  const applied = (card: PromptCard) => promptCardApplied(kind, card, prompt, parts);
  function toggle(card: PromptCard) {
    const current = applied(card);
    if (current) {
      const next = removeCard(card.id, prompt, parts);
      return onChange(next.prompt, next.cardParts);
    }
    const next = withPromptCard(kind, card, prompt, parts);
    onChange(next, rememberCard(parts, kind, card, prompt, next));
  }
  return (
    <Stack gap="xs" flex={1} mih={0}>
      <ScrollArea.Autosize style={{ flex: 1, minHeight: 0 }}>
        <PickerGrid label={`${noun} Choices`}>
          <PickerTile
            label={`New ${noun}`}
            title={`New ${noun}`}
            placeholder={icons.add}
            onToggle={() => dialogs.edit()}
          />
          {cards.map((card) => {
            const on = Boolean(applied(card));
            const cover = card.references[0];
            return (
              <PickerTile
                key={card.id}
                label={`${on ? "Remove" : "Use"} ${noun.toLowerCase()}: ${card.name}`}
                title={card.name}
                detail={card.description}
                selected={on}
                image={cover?.thumbnailUrl || cover?.url}
                placeholder={kind === "outfits" ? icons.outfit : icons.scene}
                onToggle={() => toggle(card)}
                action={
                  <CardMenu
                    kind={kind}
                    card={card}
                    withinPortal={false}
                    onEdit={() => dialogs.edit(card)}
                    onDelete={() => dialogs.remove(card)}
                  />
                }
              />
            );
          })}
        </PickerGrid>
      </ScrollArea.Autosize>
      {dialogs.dialogs}
    </Stack>
  );
}
