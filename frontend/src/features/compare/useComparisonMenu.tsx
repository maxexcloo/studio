import { useState } from "react";
import { useNavigate } from "react-router";
import type { JSONValue } from "studio-web/types";

import type { Action, ActionGroups } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { itemAction } from "../gallery/itemActions";
import { NameDialog } from "../gallery/NameDialog";
import { ofKind, useProfiles } from "../generation/composer/models";
import { useStageDraft } from "../generation/openComposer";
import { comparisonDraft } from "./compareDraft";
import {
  type Comparison,
  archived,
  comparisonTemplate,
  titleOf,
  useCompareActions,
} from "./comparisons";

const randomSeed = () => Math.floor(Math.random() * 2 ** 31);

/** A variant's output, cloud or local. */
const outputOf = (kind = "image") => (kind.replace("cloud.", "") === "video" ? "video" : "image");

/**
 * A comparison's own actions, on its page and its card: Compare Again, Compare in Composer and
 * Add Variant | Rename… | Like, Dislike | Archive, or Restore once archived. `open` leads on a card.
 */
export function useComparisonMenu() {
  const navigate = useNavigate();
  const actions = useCompareActions();
  const stage = useStageDraft();
  const { profiles } = useProfiles();
  const [renaming, setRenaming] = useState<Comparison>();
  const again = (comparison: Comparison) =>
    actions.again.mutate(comparison.id, {
      onSuccess: ({ id }) => void navigate(`/compare/${id}`),
    });
  /** Another run of the first variant, with a new seed or on another model. */
  const add = async (comparison: Comparison, change: { model?: string; label: string }) => {
    const [base] = (await comparisonTemplate(comparison.id)).variants ?? [];
    if (!base) return;
    const settings: Record<string, JSONValue> = { ...base.settings };
    const profile = ofKind(profiles, outputOf(base.kind)).find((each) => each.id === change.model);
    if (profile && profile.id !== base.model) delete settings.loras;
    else settings.seed = randomSeed();
    actions.variants.mutate({
      id: comparison.id,
      variants: [
        {
          kind: profile ? `${profile.cloud ? "cloud." : ""}${profile.kind}` : base.kind,
          label: profile ? change.label : `Seed ${settings.seed}`,
          model: profile?.id ?? base.model,
          settings,
        },
      ],
    });
  };
  const groups = (comparison: Comparison, open?: () => void): ActionGroups => {
    const opening: Action[] = open
      ? [{ id: "open", label: "Open", icon: icons.compareSideBySide, onClick: open }]
      : [];
    if (archived(comparison))
      return [
        opening,
        [
          itemAction("restore", {
            loading: actions.archive.isPending,
            onClick: () => actions.archive.mutate({ id: comparison.id, restore: true }),
          }),
        ],
      ];
    const kind = outputOf(comparison.variants?.[0]?.kind);
    const shown = new Set(comparison.variants?.map((variant) => variant.model));
    const models = ofKind(profiles, kind)
      .filter((profile) => !shown.has(profile.id))
      .sort((a, b) => a.name.localeCompare(b.name));
    const rating = (id: "like" | "dislike") =>
      itemAction(id, {
        pressed: comparison.rating === id,
        disabled: actions.edit.isPending,
        onClick: () => actions.rate(comparison, id),
      });
    return [
      [
        ...opening,
        {
          id: "again",
          label: "Compare Again",
          icon: icons.retry,
          loading: actions.again.isPending,
          onClick: () => again(comparison),
        },
        {
          id: "compare-composer",
          label: "Compare in Composer",
          icon: icons.compare,
          onClick: () => void comparisonTemplate(comparison.id).then(comparisonDraft).then(stage),
        },
        {
          id: "add-variant",
          label: "Add Variant",
          icon: icons.add,
          loading: actions.variants.isPending,
          menu: [
            [
              {
                id: "add-seed",
                label: "New Seed",
                onClick: () => void add(comparison, { label: "" }),
              },
            ],
            models.map((profile) => ({
              id: `add:${profile.id}`,
              label: profile.name,
              onClick: () => void add(comparison, { model: profile.id, label: profile.name }),
            })),
          ],
        },
      ],
      [
        {
          id: "rename",
          label: "Rename…",
          icon: icons.rename,
          onClick: () => setRenaming(comparison),
        },
      ],
      [rating("like"), rating("dislike")],
      [
        {
          id: "archive",
          label: "Archive",
          icon: icons.archive,
          loading: actions.archive.isPending,
          onClick: () => actions.archive.mutate({ id: comparison.id, restore: false }),
        },
      ],
    ];
  };
  const dialogs = (
    <NameDialog
      key={renaming?.id ?? ""}
      opened={renaming !== undefined}
      title="Rename Comparison"
      noun="comparison"
      initial={renaming ? titleOf(renaming) : ""}
      pending={actions.rename.isPending}
      error={actions.rename.error?.message}
      taken={() => false}
      onSave={(title) =>
        renaming &&
        actions.rename.mutate(
          { id: renaming.id, title },
          { onSuccess: () => setRenaming(undefined) },
        )
      }
      onClose={() => {
        setRenaming(undefined);
        actions.rename.reset();
      }}
    />
  );
  return { groups, dialogs, actions };
}
