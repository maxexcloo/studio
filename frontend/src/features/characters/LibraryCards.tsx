import { Alert, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { SectionHeader, SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { useListFilters } from "../../ui/useListFilters";
import { PickerGrid } from "../generation/Picker";
import { LibraryCard } from "./CardImages";
import { CharacterMenu, useCharacterDialogs } from "./CharacterDialogs";
import { charactersQuery } from "./queries";

/** Library › People: the account's characters, newest first, each with its ⋯ menu. */
export function LibraryCards({
  heading,
  query,
  onQueryChange,
}: {
  heading: ReactNode;
  query: string;
  onQueryChange: (query: string) => void;
}) {
  const listing = useQuery(charactersQuery);
  const dialogs = useCharacterDialogs();
  const { rows, toolbar } = useListFilters(listing.data ?? [], {
    References: (card) => (card.references.length ? "With References" : "Without References"),
  });
  const words = query.trim().toLocaleLowerCase();
  const cards = rows
    .filter(
      (card) => !words || `${card.name} ${card.description}`.toLocaleLowerCase().includes(words),
    )
    .reverse();
  return (
    <>
      <SectionHeader heading={heading}>
        <SectionToolbar
          label="People"
          query={query}
          onQueryChange={onQueryChange}
          {...toolbar}
          actions={
            <ToolbarAction label="New Person" icon={icons.add} onClick={() => dialogs.edit()} />
          }
        />
      </SectionHeader>
      {listing.error ? (
        <Alert color="red">{listing.error.message}</Alert>
      ) : listing.isPending ? (
        <LoadingState fill label="Loading People" />
      ) : !cards.length ? (
        <EmptyState>{listing.data.length && words ? "No matches." : "No people."}</EmptyState>
      ) : (
        <PickerGrid
          label="People"
          style={{
            gridTemplateColumns:
              "repeat(auto-fill, minmax(min(100%, max(9rem, calc((100% - 3 * var(--mantine-spacing-xs)) / 4))), 1fr))",
          }}
        >
          {cards.map((card) => (
            <LibraryCard
              key={card.id}
              name={card.name}
              images={card.references}
              menu={
                <CharacterMenu
                  card={card}
                  onEdit={() => dialogs.edit(card)}
                  onDelete={() => dialogs.remove(card)}
                />
              }
            >
              {card.description && (
                <Text size="sm" c="dimmed" lineClamp={1}>
                  {card.description}
                </Text>
              )}
              {card.missing > 0 && (
                <Text size="xs" c="dimmed">
                  {`${card.missing} deleted from the gallery`}
                </Text>
              )}
            </LibraryCard>
          ))}
        </PickerGrid>
      )}
      {dialogs.dialogs}
    </>
  );
}
