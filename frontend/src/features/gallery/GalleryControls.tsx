import { Button } from "@mantine/core";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";

import { SelectToggle } from "../../ui/SelectToggle";
import { useHeldWhile } from "../../ui/useHeldWhile";
import { ViewMenu } from "../../ui/ViewMenu";
import { chipProps, iconChipProps } from "../generation/chip";
import { ChatSetPicker } from "./ChatSetPicker";
import { ShowToggles } from "./GalleryFilters";
import { GalleryImport, type useGalleryUpload } from "./GalleryImport";
import { GalleryMediaToolbar } from "./GalleryToolbar";
import { mediaTitle } from "./mediaLabels";
import {
  type SimilarStrictness,
  similarChipLabels,
  similarStrictnessOptions,
} from "./similarStrictness";
import type { useGalleryListing } from "./useGalleryListing";
import type { GalleryView, PageState, useGalleryRoute } from "./useGalleryRoute";
import type { useGallerySelectionController } from "./useGallerySelectionController";

export function galleryViewMenu(
  { routeView, saved, setCountsWanted, showView, viewButton }: ReturnType<typeof useGalleryRoute>,
  { collectionCounts, comparisons, counts, results }: ReturnType<typeof useGalleryListing>,
  selecting: boolean,
) {
  return (
    <ViewMenu<GalleryView>
      label="Gallery View"
      ref={viewButton}
      onOpen={() => setCountsWanted(true)}
      value={
        routeView ??
        (saved.current ? `saved:${saved.current}` : results.uploads ? "uploads" : "gallery")
      }
      groups={[
        [
          { value: "gallery", label: "Gallery", count: counts?.gallery },
          { value: "uploads", label: "Uploads", count: counts?.uploads },
        ],
        [
          { value: "chats", label: "Chats", count: collectionCounts?.chats },
          { value: "comparisons", label: "Comparisons", count: comparisons?.length },
          {
            value: "review",
            label: "Review",
            disabled: selecting,
            count: counts?.review,
          },
          { value: "sets", label: "Sets", count: collectionCounts?.sets },
        ],
        ...(saved.choices.length ? [saved.choices] : []),
      ]}
      actions={routeView ? [] : saved.actions}
      onChange={showView}
    />
  );
}

export function useGalleryControls(
  {
    base,
    chat,
    chatCollection,
    chatTurn,
    collection,
    dropState,
    filters,
    itemId,
    kind,
    latest,
    location,
    query,
    removeSimilar,
    routerNavigate,
    setFilters,
    setId,
    setQuery,
    setSort,
    setStrictness,
    similar,
    sort,
    strictness,
    turn,
  }: ReturnType<typeof useGalleryRoute>,
  { gallery, loaded }: ReturnType<typeof useGalleryListing>,
  { doneSelecting, selection, selectionButton }: ReturnType<typeof useGallerySelectionController>,
  upload: ReturnType<typeof useGalleryUpload>,
  phone: boolean,
  view: ReactNode,
) {
  const similarSource = loaded.find((item) => item.id === similar);
  const collectionBack = collection && !chatCollection && (
    <Button
      variant="subtle"
      color="gray"
      size="compact-sm"
      leftSection={<ArrowLeft size={14} />}
      onClick={() => void routerNavigate(-1)}
    >
      Back to Sets
    </Button>
  );
  const chatSets = chat && (
    <ChatSetPicker
      kind={kind}
      chat={chat}
      turn={turn}
      setId={setId}
      onChange={(id) => {
        if ((id || "") === setId) return;
        void routerNavigate(base, {
          replace: true,
          state: { ...latest.current.state, set: id } satisfies PageState,
        });
        window.scrollTo({ top: 0 });
      }}
    />
  );
  // The viewer covers the toolbar, which keeps its last render while the viewer steps.
  const toolbarControls = useHeldWhile(
    <GalleryMediaToolbar
      view={
        chatCollection ? (
          chatSets
        ) : (
          <>
            {phone && collectionBack}
            {view}
          </>
        )
      }
      query={query}
      onQueryChange={setQuery}
      kind={kind}
      value={filters}
      onChange={setFilters}
      sort={sort}
      onSortChange={(next) => {
        setSort(next);
        if (similar) removeSimilar();
        window.scrollTo({ top: 0 });
      }}
      count={gallery.data?.pages.at(-1)?.totalApprox}
      chipTools={!chatCollection && chatSets}
      extraChips={[
        ...(similar
          ? [
              {
                key: "similar",
                label: `${similarChipLabels[strictness]} ${similarSource ? mediaTitle(similarSource) : "Image"}`,
                remove: removeSimilar,
                choice: {
                  label: "Strictness",
                  value: strictness,
                  options: similarStrictnessOptions,
                  onChange: (value: string) => setStrictness(value as SimilarStrictness),
                },
              },
            ]
          : []),
        ...(setId
          ? [
              {
                key: "set",
                label: `Set: ${loaded[0]?.resultSet?.id === setId ? loaded[0].resultSet.title || "Untitled Set" : "Selected Set"}`,
                remove: () => dropState("set"),
              },
            ]
          : []),
        ...(chat && !chatCollection
          ? [
              {
                key: "chat",
                label: turn ? "This Turn" : "This Chat",
                remove: () => {
                  dropState("show");
                  dropState("turn");
                  dropState("chat");
                },
                ...(chatTurn
                  ? {
                      choice: {
                        label: "Chat Results",
                        value: turn ? "turn" : "chat",
                        options: [
                          { value: "turn", label: "This Turn" },
                          { value: "chat", label: "This Chat" },
                        ],
                        onChange: (value: string) =>
                          void routerNavigate(location.pathname, {
                            replace: true,
                            state: {
                              ...location.state,
                              set: undefined,
                              show: value === "chat" ? "chat" : undefined,
                            } satisfies PageState,
                          }),
                      },
                    }
                  : {}),
              },
            ]
          : []),
      ]}
      toggles={
        !chatCollection && <ShowToggles label="Origin" value={filters} onChange={setFilters} />
      }
      actions={
        <>
          {!chatCollection && <GalleryImport upload={upload} />}
          {/* Select stays in place, pressed while selecting; pressing it again ends selection. */}
          <SelectToggle
            chip
            {...(phone ? iconChipProps : chipProps)}
            ref={selectionButton}
            selecting={selection.selecting}
            disabled={!loaded.length && !selection.selecting}
            onClick={selection.selecting ? doneSelecting : selection.start}
          />
        </>
      }
    />,
    Boolean(itemId),
  );

  return { collectionBack, toolbarControls };
}
