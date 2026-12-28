import { useNavigate } from "@solidjs/router";
import {
  Archive,
  ArrowUpRight,
  Blend,
  Images,
  Pencil,
  Plus,
  RefreshCw,
  Repeat2,
  RotateCcw,
} from "lucide";

import type { CompareComparison, JSONValue, StoreMedia } from "../../api/types.gen";
import { canRun } from "../../data/models";
import { noop, reportError } from "../../queries/client";
import {
  comparisonTemplate,
  useAddVariants,
  useArchiveComparison,
  useCompareAgain,
  useRenameComparison,
} from "../../queries/compare";
import { type MediaModel, offered, useMediaModels, useModels } from "../../queries/models";
import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { byFamily } from "../../ui/menu-items";
import { recreate } from "../composer/draft";
import { useOpenComposer } from "../composer/over";
import { ABOUT } from "../gallery/about";
import { narrow, openNarrowed } from "../gallery/state";
import { comparisonDraft } from "./draft";

const icon = (of: Parameters<typeof Icon>[0]["of"]) => <Icon of={of} />;

/** A comparison's own actions: Compare Again, Recreate in Composer, Add Variant, Rename, Archive or Restore. */
export function useComparisonMenu() {
  const navigate = useNavigate(),
    openComposer = useOpenComposer();
  const again = useCompareAgain(),
    rename = useRenameComparison(),
    archive = useArchiveComparison(),
    add = useAddVariants(),
    local = useModels(),
    models = useMediaModels();
  const seed = () => Math.floor(Math.random() * 2 ** 31);

  /** Another run of the first variant, with a new seed or on another model. */
  const addVariant = async (c: CompareComparison, model?: MediaModel) => {
    let base;
    try {
      [base] = (await comparisonTemplate(c.id)).variants ?? [];
    } catch (e) {
      reportError(e);
      return;
    }
    if (!base) return;
    const settings: Record<string, JSONValue> = { ...base.settings };
    if (model) delete settings.loras;
    else settings.seed = seed();
    void add
      .mutate({
        id: c.id,
        variants: [
          {
            kind: base.kind,
            label: model ? model.name : `Seed ${settings.seed}`,
            model: model?.id ?? base.model,
            provider: model ? (model.cloud ? "cloud" : "radiance") : base.provider,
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
          icon: icon(RotateCcw),
          onSelect: () => void archive.mutate({ id: c.id, restore: true }).catch(noop),
        },
      ];
    const kind = c.variants?.[0]?.kind;
    const shown = new Set(c.variants?.map((v) => v.model));
    return [
      // A side that was uploaded has no model to run.
      ...(c.variants?.[0]?.model
        ? [
            {
              label: "Add Variant",
              description: "Adds the first on a new seed.",
              icon: icon(Plus),
              split: true,
              onSelect: () => void addVariant(c),
              // As Run Again lists them: the models that can run, by family, then the run on its own model.
              items: [
                ...byFamily(
                  (kind === "image" || kind === "video" ? offered(models.loaded(kind)) : []).filter(
                    (m) => !shown.has(m.id) && canRun(m),
                  ),
                  (m) => ({ label: m.name, onSelect: () => void addVariant(c, m) }),
                  local.data?.find((m) => m.id === c.variants?.[0]?.model)?.familyName,
                ),
                {
                  label: "New Seed",
                  description: "Adds the first on a new seed.",
                  divider: true,
                  onSelect: () => void addVariant(c),
                },
              ],
            },
          ]
        : []),
      ...(c.variants?.every((v) => v.model)
        ? [
            {
              label: "Compare Again",
              description: "Runs it again as a new one.",
              icon: icon(RefreshCw),
              onSelect: () =>
                void again.mutate(c.id).then((r) => navigate(`/compare/${r.id}`), noop),
            },
          ]
        : []),
      {
        label: "Compare in Composer",
        description: "Loads its setup to change.",
        icon: icon(Blend),
        onSelect: () =>
          void comparisonTemplate(c.id).then((t) => {
            comparisonDraft(t);
            openComposer();
          }, reportError),
      },
      ...(c.parentId
        ? [
            {
              label: "Open Earlier Comparison",
              description: "Opens the one this came from.",
              icon: icon(ArrowUpRight),
              onSelect: () => navigate(`/compare/${c.parentId}`),
            },
          ]
        : []),
      {
        label: "Recreate in Composer",
        description: ABOUT.toComposer,
        icon: icon(Repeat2),
        disabled: !first,
        onSelect: () => {
          recreate(first!);
          openComposer();
        },
      },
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
      ...(c.setId && c.variants?.some((v) => v.jobId !== undefined)
        ? [
            {
              divider: true,
              label: "Show in Gallery",
              icon: icon(Images),
              onSelect: () => {
                const to = kind === "video" ? "video" : "image";
                openNarrowed(navigate, to, () =>
                  narrow(to, { set: { id: c.setId!, title: c.title || c.prompt } }),
                );
              },
            },
          ]
        : []),
      {
        divider: true,
        label: "Archive",
        icon: icon(Archive),
        onSelect: () => void archive.mutate({ id: c.id, restore: false }).then(back, noop),
      },
    ];
  };
}
