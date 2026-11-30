import { Alert, Button, Group, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useLocation, useNavigate } from "react-router";

import { type CardKind, cardKinds, characterViews } from "../../../../shared/characters";
import { titleCase } from "../../../../shared/titles";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { SectionHeader, SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { SortMenu } from "../../ui/SortMenu";
import { PickerGrid } from "../generation/Picker";
import { CardMenu } from "./CardActions";
import { CardThumbnails, LibraryCard } from "./CardImages";
import { cardSortGroups, listedCards, useCardListing } from "./cardListing";
import { characterDetail } from "./CharacterChoices";
import { CharacterMenu, useCharacterDialogs } from "./CharacterDialogs";
import { sheetViews } from "./CharacterEditor";
import { usePromptCardDialogs } from "./PromptCardDialogs";
import {
  type CharacterCard,
  type PromptCard,
  type PromptCardKind,
  charactersQuery,
  promptCardsQuery,
} from "./queries";
import { libraryCardsPath, useCardFrom } from "./useCardFrom";
import { useCardInComposer } from "./useCardInComposer";
import { useCardSelection } from "./useCardSelection";

const views = Object.entries(cardKinds).map(([value, { name }]) => ({
  value,
  label: titleCase(name),
}));

export function LibraryCards({ heading, active }: { heading: ReactNode; active: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  const requested = new URLSearchParams(location.search).get("card") || "";
  const kind = Object.hasOwn(cardKinds, requested) ? (requested as CardKind) : "characters";
  const [query, setQuery] = useState("");
  const shared = {
    active,
    heading,
    query,
    onQueryChange: setQuery,
    onKindChange: (value: string) =>
      navigate(libraryCardsPath(value as CardKind), { replace: true, state: location.state }),
  };
  return kind === "characters" ? (
    <Characters {...shared} />
  ) : (
    <PromptCards key={kind} kind={kind} {...shared} />
  );
}

type ListProps = {
  active: boolean;
  heading: ReactNode;
  query: string;
  onQueryChange: (query: string) => void;
  onKindChange: (kind: string) => void;
};

function CardList<T extends CharacterCard | PromptCard>({
  heading,
  query,
  onQueryChange,
  onKindChange,
  kind,
  records,
  busy,
  error,
  fromGallery,
  onNew,
  children,
}: Omit<ListProps, "active"> & {
  kind: CardKind;
  records?: T[];
  busy: boolean;
  error?: Error | null;
  fromGallery: ReturnType<typeof useCardFrom>;
  onNew: () => void;
  children: (card: T, selection: ReturnType<typeof useCardSelection>) => ReactNode;
}) {
  const order = useCardListing("library", kind);
  const cards = listedCards(records, query, order.sort);
  const selection = useCardSelection(kind, records, cards);
  const noun = titleCase(cardKinds[kind].name);
  const label = `${noun}s`;
  return (
    <>
      <SectionHeader heading={heading} singleLine>
        <SectionToolbar
          label="Cards"
          views={views}
          view={kind}
          onViewChange={onKindChange}
          query={query}
          onQueryChange={onQueryChange}
          actions={
            <>
              <SortMenu
                label="Sort Cards"
                groups={cardSortGroups}
                value={order.sort}
                onChange={order.setSort}
                withinPortal
              />
              {selection.toggle}
              <ToolbarAction label={`New ${noun}`} icon={icons.add} onClick={onNew} />
            </>
          }
        />
      </SectionHeader>
      {selection.bar}
      {fromGallery.error && (
        <Alert color="red">
          <Group justify="space-between">
            <Text size="sm">{fromGallery.error.message}</Text>
            <Button variant="default" size="compact-sm" onClick={fromGallery.retry}>
              Retry
            </Button>
          </Group>
        </Alert>
      )}
      {error ? (
        <Alert color="red">{error.message}</Alert>
      ) : busy ? (
        <LoadingState fill label={`Loading ${label}`} />
      ) : !cards.length ? (
        <EmptyState>{records?.length && query.trim() ? "No Matches" : `No ${label}`}</EmptyState>
      ) : (
        <PickerGrid
          label={label}
          style={{
            gridTemplateColumns:
              "repeat(auto-fill, minmax(min(100%, max(9rem, calc((100% - 3 * var(--mantine-spacing-xs)) / 4))), 1fr))",
          }}
        >
          {cards.map((card) => children(card, selection))}
        </PickerGrid>
      )}
    </>
  );
}

function Characters({ active, ...props }: ListProps) {
  const listing = useQuery(charactersQuery);
  const dialogs = useCharacterDialogs();
  const start = useCardFrom(active, (asset, named) =>
    dialogs.edit(undefined, { references: [asset], ...named }),
  );
  const use = useCardInComposer();
  return (
    <>
      <CardList
        kind="characters"
        records={listing.data}
        busy={listing.isPending}
        error={listing.error}
        fromGallery={start}
        onNew={() => dialogs.edit()}
        {...props}
      >
        {(card, selection) => (
          <LibraryCard
            key={card.id}
            name={card.name}
            images={card.references}
            candidates={
              card.candidates ||
              characterViews.map((role) => card.viewCandidates?.[role]).find(Boolean)
            }
            onUse={
              !selection.active && card.references.length ? () => use.character(card) : undefined
            }
            selection={selection.control(card)}
            menu={
              !selection.active && (
                <CharacterMenu
                  card={card}
                  onEdit={() => dialogs.edit(card)}
                  onSheet={() => dialogs.sheet(card)}
                  onReference={
                    card.references.length > 1 ? () => use.character(card, true) : undefined
                  }
                  onDelete={() => dialogs.remove(card)}
                />
              )
            }
          >
            {card.description && (
              <Text size="sm" c="dimmed" lineClamp={2}>
                {card.description}
              </Text>
            )}
            <CharacterStory card={card} />
            <Text size="xs" c="dimmed">
              {[characterDetail(card), card.missing && `${card.missing} deleted from the gallery`]
                .filter(Boolean)
                .join(" · ")}
            </Text>
            {sheetViews(card).length > 0 && (
              <CardThumbnails label={`${card.name}'s Sheet`} images={sheetViews(card)} views />
            )}
          </LibraryCard>
        )}
      </CardList>
      {dialogs.dialogs}
      {use.dialog}
    </>
  );
}

function PromptCards({ active, kind, ...props }: ListProps & { kind: PromptCardKind }) {
  const listing = useQuery(promptCardsQuery(kind));
  const dialogs = usePromptCardDialogs(kind);
  const start = useCardFrom(active, (asset, named) => dialogs.edit(undefined, [asset], named));
  const use = useCardInComposer();
  return (
    <>
      <CardList
        kind={kind}
        records={listing.data}
        busy={listing.isPending}
        error={listing.error}
        fromGallery={start}
        onNew={() => dialogs.edit()}
        {...props}
      >
        {(card, selection) => (
          <LibraryCard
            key={card.id}
            name={card.name}
            images={card.references}
            candidates={card.candidates}
            onUse={selection.active ? undefined : () => use.promptCard(kind, card)}
            selection={selection.control(card)}
            menu={
              !selection.active && (
                <CardMenu
                  kind={kind}
                  card={card}
                  onEdit={() => dialogs.edit(card)}
                  onDelete={() => dialogs.remove(card)}
                />
              )
            }
          >
            <Text size="sm" c="dimmed" lineClamp={3}>
              {card.description}
            </Text>
          </LibraryCard>
        )}
      </CardList>
      {dialogs.dialogs}
    </>
  );
}
/** A card's age, job, backstory, likes and dislikes, where it has them. */
function CharacterStory({ card }: { card: CharacterCard }) {
  const lines = [
    [card.age && `Age ${card.age}`, card.job].filter(Boolean).join(" · "),
    card.backstory,
    [
      card.likes && `Likes ${card.likes.split("\n").join(", ")}`,
      card.dislikes && `Dislikes ${card.dislikes.split("\n").join(", ")}`,
    ]
      .filter(Boolean)
      .join(" · "),
  ].filter(Boolean);
  return lines.map((line) => (
    <Text key={line} size="sm" c="dimmed" lineClamp={3}>
      {line}
    </Text>
  ));
}
