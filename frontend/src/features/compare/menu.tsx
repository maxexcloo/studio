import { useNavigate } from "@solidjs/router";
import { Archive, Blend, Images, Pencil, Plus, RefreshCw, Repeat2, RotateCcw, Undo2 } from "lucide";

import type { CompareComparison, JSONValue, StoreMedia } from "../../api/types.gen";
import {
  comparisonTemplate,
  useAddVariants,
  useArchiveComparison,
  useCompareAgain,
  useRenameComparison,
} from "../../queries/compare";
import { modelName, useModels } from "../../queries/models";
import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { byFamily, group } from "../../ui/menu-items";
import { recreate } from "../composer/draft";
import { noop } from "../gallery/actions";
import { GALLERIES, narrow } from "../gallery/state";
import { comparisonDraft } from "./draft";

const icon = (of: Parameters<typeof Icon>[0]["of"]) => <Icon of={of} />;

/** A comparison's own actions: Compare Again, Recreate in Composer, Add Variant, Rename, Archive or Restore. */
export function useComparisonMenu() {
  const navigate = useNavigate();
  const again = useCompareAgain(),
    rename = useRenameComparison(),
    archive = useArchiveComparison(),
    add = useAddVariants(),
    models = useModels();
  const seed = () => Math.floor(Math.random() * 2 ** 31);

  /** Another run of the first variant, with a new seed or on another model. */
  const addVariant = async (c: CompareComparison, model?: string) => {
    const [base] = (await comparisonTemplate(c.id)).variants ?? [];
    if (!base) return;
    const settings: Record<string, JSONValue> = { ...base.settings };
    if (model && model !== base.model) delete settings.loras;
    else settings.seed = seed();
    void add
      .mutate({
        id: c.id,
        variants: [
          {
            kind: base.kind,
            label: model ? modelName(models.data, model) : `Seed ${settings.seed}`,
            model: model ?? base.model,
            settings,
          },
        ],
      })
      .catch(noop);
  };

  return (c: CompareComparison, first?: StoreMedia, back?: () => void): MenuItem[] => {
    if (c.archivedAt !== undefined)
      return [
        {
          label: "Restore",
          description: "Brings it back to the Comparisons list.",
          icon: icon(RotateCcw),
          onSelect: () => void archive.mutate({ id: c.id, restore: true }).catch(noop),
        },
      ];
    const kind = c.variants?.[0]?.kind;
    const shown = new Set(c.variants?.map((v) => v.model));
    return [
      {
        label: "Add Variant",
        icon: icon(Plus),
        items: [
          {
            label: "New Seed",
            description: "Adds another run of the first variant on a new seed.",
            onSelect: () => void addVariant(c),
          },
          ...group(
            byFamily(
              (models.data ?? [])
                .filter((m) => m.capabilities?.kind === kind && !shown.has(m.id))
                .map((m) => ({
                  id: m.id,
                  name: modelName(models.data, m.id),
                  family: m.familyName ?? "Other",
                })),
              (m) => ({ label: m.name, onSelect: () => void addVariant(c, m.id) }),
            ),
          ),
        ],
      },
      {
        label: "Compare Again",
        description: "Runs the whole comparison again as a new one.",
        icon: icon(RefreshCw),
        onSelect: () => void again.mutate(c.id).then((r) => navigate(`/compare/${r.id}`), noop),
      },
      {
        label: "Compare in Composer",
        description: "Loads its setup into the composer to change.",
        icon: icon(Blend),
        onSelect: () =>
          void comparisonTemplate(c.id).then((t) => {
            comparisonDraft(t);
            navigate("/create");
          }, noop),
      },
      ...(c.parentId
        ? [
            {
              label: "Open Earlier Comparison",
              description: "Opens the comparison this was run again from.",
              icon: icon(Undo2),
              onSelect: () => navigate(`/compare/${c.parentId}`),
            },
          ]
        : []),
      {
        label: "Recreate in Composer",
        description: "Loads the first result's prompt and settings.",
        icon: icon(Repeat2),
        disabled: !first,
        onSelect: () => {
          recreate(first!);
          navigate("/create");
        },
      },
      ...(c.setId && c.variants?.some((v) => v.jobId !== undefined)
        ? [
            {
              label: "Show in Gallery",
              description: "Opens the gallery on this comparison's results.",
              icon: icon(Images),
              onSelect: () => {
                const to = kind === "video" ? "video" : "image";
                narrow(to, { set: { id: c.setId!, title: c.title || c.prompt } });
                navigate(GALLERIES[to]);
              },
            },
          ]
        : []),
      {
        divider: true,
        label: "Rename…",
        icon: icon(Pencil),
        onSelect: () =>
          askText({
            title: "Rename Comparison",
            label: "Title",
            action: "Rename",
            initial: c.title,
            run: (title) => void rename.mutate({ id: c.id, title }),
          }),
      },
      {
        divider: true,
        label: "Archive",
        description: "Hides it from the Comparisons list; Restore brings it back.",
        icon: icon(Archive),
        onSelect: () => void archive.mutate({ id: c.id, restore: false }).then(back, noop),
      },
    ];
  };
}
