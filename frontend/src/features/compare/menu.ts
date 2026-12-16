import { useNavigate } from "@solidjs/router";

import type { CompareComparison, JSONValue, StoreMedia } from "../../api/types.gen";
import {
  comparisonTemplate,
  useAddVariants,
  useArchiveComparison,
  useCompareAgain,
  useRenameComparison,
} from "../../queries/compare";
import { modelName, useModels } from "../../queries/models";
import type { MenuItem } from "../../ui/menu";
import { recreate } from "../composer/draft";
import { noop } from "../gallery/actions";
import { askText } from "../gallery/dialogs";
import { choose, clearFilters, setTransient } from "../gallery/state";
import { comparisonDraft } from "./draft";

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
          onSelect: () => void archive.mutate({ id: c.id, restore: true }).catch(noop),
        },
      ];
    const kind = c.variants?.[0]?.kind;
    const shown = new Set(c.variants?.map((v) => v.model));
    return [
      {
        label: "Add Variant",
        items: [
          { label: "New Seed", onSelect: () => void addVariant(c) },
          ...(models.data ?? [])
            .filter((m) => m.capabilities?.kind === kind && !shown.has(m.id))
            .map((m) => ({
              label: modelName(models.data, m.id),
              onSelect: () => void addVariant(c, m.id),
            }))
            .sort((a, b) => a.label.localeCompare(b.label)),
        ],
      },
      {
        label: "Compare Again",
        onSelect: () => void again.mutate(c.id).then((r) => navigate(`/compare/${r.id}`), noop),
      },
      {
        label: "Compare in Composer",
        onSelect: () =>
          void comparisonTemplate(c.id).then((t) => {
            comparisonDraft(t);
            navigate("/create");
          }, noop),
      },
      {
        label: "Recreate in Composer",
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
              onSelect: () => {
                const to = kind === "video" ? "video" : "image";
                choose(to, { view: "all" });
                clearFilters(to);
                setTransient(to, { set: { id: c.setId!, title: c.title || c.prompt } });
                navigate(to === "video" ? "/videos" : "/images");
              },
            },
          ]
        : []),
      {
        divider: true,
        label: "Rename…",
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
        onSelect: () => void archive.mutate({ id: c.id, restore: false }).then(back, noop),
      },
    ];
  };
}
