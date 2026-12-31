import { useLocation, useNavigate } from "@solidjs/router";
import { AudioLines, Hash, ImagePlus, Layers, ScanSearch, Sparkles, Speech } from "lucide";
import { flush } from "solid-js";

import { api } from "../../../api/client";
import type { StoreMedia } from "../../../api/types.gen";
import { GUIDES, OFF, useEnhanceChoices } from "../../../app/enhance/enhance";
import { galleryOf, openReview } from "../../../app/gallery/gallery-state";
import { useItemChoices, type LoraMenu } from "../../../app/items/item-choices";
import { useReviewFirst } from "../../../app/items/review-first";
import { setMasking, useOpenComposer, useOverViewer } from "../../../app/viewer/over";
import { firstReady } from "../../../data/models/models";
import { leave } from "../../../lib/history/back";
import { persisted } from "../../../lib/saved/persisted";
import { useMe } from "../../../queries/account/settings";
import { ready } from "../../../queries/client/client";
import { runTitle } from "../../../queries/jobs/runs";
import { useTemplates } from "../../../queries/library/library";
import { useAssistantModel } from "../../../queries/models/assistant";
import { offered, useMediaModels } from "../../../queries/models/models";
import { useModelClasses } from "../../../queries/models/work";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import { choice, shared } from "../../../ui/menus/menu-items";
import { toast } from "../../../ui/notices/toast";
import {
  addItemReference,
  addVoices,
  animate,
  applyRecipe,
  chooseModel,
  composer,
  editPicture,
  randomSeed,
  recreate,
  referenceFailed,
  switchKind,
  takeLoras,
  updateDraft,
  type Kind as MediaKind,
} from "../../composer/draft/draft";
import { askMask } from "../../composer/mask/mask-ask";
import { useSaveAsRecipe } from "../../composer/settings/recipes";
import { openVoice } from "../../composer/voices/voice";
import { type Checked, reviewPrompt } from "../dialogs/review-prompt";
import { chatOf, ofChats, stacked } from "../facts/stands-for";
import { asked, proposeChange, queueChange, type ChangeAsk } from "../runs/change";
import { useFix } from "../runs/fix-job";
import { whileWriting, type Options, type useItemJobs } from "../runs/item-jobs";
import { itemContext, useSuggestions } from "../runs/suggestions";
import { useFindSimilar } from "../send/show-results";
import { useAnimateMenu, useAnimateRun } from "./animate-menu";
import { useEditMenu, useEditSettings } from "./edit-menu";
import { useLoraRows, useLoraSetting } from "./lora-rows";
import { useMoreLikeThis } from "./queries";
import { runMenu, useRecreateMenu, useRecreateSettings } from "./recreate-menu";
import { useUpscaleMenu } from "./upscale-menu";

/** How many variations More Like This writes, the most Studio takes at once by default. */
const MORE_COUNTS = [1, 2, 3, 4];
const [likeThis, setLikeThis] = persisted("more-like-this", { count: 4 });

/**
 * The submenus of an item's actions: Animate (Extend on a clip), Edit, Recreate, Upscale and Discover, one
 * definition for tiles, the viewer, the selection and Dream's deck. `want` asks for an item's
 * suggestions as its Animate, Edit or Recreate menu is about to open.
 */
export function useItemMenus(options: Options, jobs: ReturnType<typeof useItemJobs>) {
  const { again, edit, rerun, writing } = jobs;
  const navigate = useNavigate(),
    location = useLocation(),
    openComposer = useOpenComposer(),
    overViewer = useOverViewer();
  const me = useMe(),
    writer = useAssistantModel(),
    review = useReviewFirst(),
    choices = useItemChoices(),
    editing = useEditSettings(),
    recreating = useRecreateSettings(),
    enhance = useEnhanceChoices(),
    models = useMediaModels(),
    classes = useModelClasses(),
    saveAsRecipe = useSaveAsRecipe(),
    templates = useTemplates("change");
  const loraRows = useLoraRows(),
    loraSetting = useLoraSetting(loraRows);
  const more = useMoreLikeThis();
  const findSimilar = useFindSimilar();
  const fix = useFix(options);
  const compose = (fill: () => void) => {
    fill();
    options.onCompose?.();
    openComposer();
  };

  const contextOf = (m: StoreMedia) => itemContext(m.id) || undefined;
  /** Splits multi-line custom input into separate prompts when running without the assistant. */
  const splitLines = (text: string) => {
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    return lines.length > 1 ? lines : [text.trim()];
  };
  // The assistant writes the change; with Check Prompt on, or for a video, its
  // proposal opens for review and runs as it stands.
  const change = (m: StoreMedia, ask: ChangeAsk) => {
    const model = writer();
    const generationModel = choices.recreateModel(m);
    if (!model || !writing()) {
      if (!("change" in ask)) return;
      const list = splitLines(ask.change);
      for (const item of list) {
        if (m.kind === "image") void edit(m, item);
        else void again(m, { change: item });
      }
      return;
    }
    choices.noteFallback(m, "recreate");
    const context = contextOf(m);
    if (!review.first() && m.kind === "image")
      return void whileWriting(
        m.id,
        "recreate",
        queueChange(
          m,
          ask,
          model,
          choices.count(m),
          context,
          generationModel !== m.model ? generationModel : undefined,
        ),
      );
    reviewPrompt({
      kind: m.kind,
      write: () =>
        proposeChange(m, ask, model, context, {
          generationModel,
          mode: "recreate",
          variants: choices.count(m),
        }),
      run: async (list, shape) => {
        const baseOpts = {
          ...shape,
          seed: m.settings.seed,
          enhance: OFF,
          enhanceAddOns: enhance.addOnsFallback().filter((a) => a === GUIDES),
        };
        for (const checked of list)
          await again(
            m,
            { ...baseOpts, ...checked, ...(list.length > 1 ? { count: 1 } : {}) },
            generationModel,
          );
      },
      settings: () => recreating(m),
    });
  };
  // An edit the assistant writes runs on the Edit menu's model, keeping the image, or a clip's on a
  // video model that takes it; with Check Prompt on, its proposal opens for review first.
  const editChange = (m: StoreMedia, ask: ChangeAsk, now = false) => {
    const model = writer();
    const run = async (list: Checked[]) => {
      choices.noteFallback(m, "edit");
      const target = choices.runsOn(m, "edit");
      for (const { prompt, history } of list)
        await (m.kind === "video"
          ? jobs.editClip(m, prompt, target!, history)
          : edit(m, prompt, history, true));
    };
    if (!model || !writing()) {
      if ("change" in ask) void run(splitLines(ask.change).map((prompt) => ({ prompt })));
      return;
    }
    if (review.first() && !now)
      return reviewPrompt({
        kind: m.kind,
        write: () =>
          proposeChange(m, ask, model, contextOf(m), {
            generationModel: choices.runsOn(m, "edit"),
            loras: choices.loras(m, "edit")?.map((l) => l.name),
            mode: "edit",
          }),
        run,
        settings: () => editing(m),
      });
    choices.noteFallback(m, "edit");
    const generationModel = choices.runsOn(m, "edit");
    void whileWriting(
      m.id,
      "edit",
      api.request("POST /api/assistant/edit", {
        body: {
          ...asked(ask),
          context: contextOf(m),
          id: m.id,
          loras: choices.loras(m, "edit"),
          mode: "edit",
          model,
          generationModel,
        },
      }),
    ).then(
      (r) => {
        if (r.jobs?.[0]) options.onJob?.(r.jobs[0]);
        if (r.summary) toast(r.summary);
      },
      (e: Error) => void toast.error(e.message),
    );
  };
  const animating = useAnimateRun(jobs);
  const suggestions = useSuggestions((mode, m, request) =>
    mode === "motion"
      ? animating.motion(m, request)
      : mode === "edit"
        ? editChange(m, { change: request })
        : change(m, { change: request }),
  );
  const changeTemplates = () => ready(templates) ?? [];

  // More Like This offers every model that can run it, Original Model and Choose…,
  // under how many to make.
  const moreLikeThis = (m: StoreMedia): MenuItem => {
    const row: MenuItem = {
      label: "More Like This",
      description: "Writes variations of its prompt.",
      icon: <Icon of={Sparkles} />,
    };
    const run = (
      x: StoreMedia,
      generationModel?: string,
      how?: "default" | "original" | "picked",
    ) => {
      if (how === "picked" && generationModel) choices.setModel("recreate", generationModel);
      const target =
        how === "original"
          ? undefined
          : how === "picked"
            ? generationModel === x.model
              ? undefined
              : generationModel
            : (() => {
                choices.noteFallback(x, "recreate");
                const active = choices.recreateModel(x);
                return active && active !== x.model ? active : undefined;
              })();
      more.mutate({ id: x.id, model: writer()!, generationModel: target, count: likeThis.count });
    };
    const count = choice(
      "Count",
      <Icon of={Hash} />,
      MORE_COUNTS.map((n) => ({ label: String(n), value: n })),
      likeThis.count,
      (count) => setLikeThis({ count }),
    );
    return runMenu(rerun, m, row, run, [shared(count)], (x) => !!x.prompt && !!writer());
  };

  // Review on what the item was made with: a folded chat's tile stands for all of it, any other
  // for its run.
  const reviewRow = (m: StoreMedia) => {
    if (!m.setId || m.hidden) return [];
    const set = { id: m.setId, title: runTitle(m) };
    const chat = stacked(m) && ofChats(m);
    return [
      {
        id: "discover-review",
        label: chat ? "Review Chat" : "Review Run",
        icon: <Icon of={Layers} />,
        onSelect: () =>
          openReview(navigate, galleryOf(m.kind), { thread: chatOf(m), ...(!chat && { set }) }),
      },
    ];
  };

  // A song joins the video draft as its soundtrack, which moves to a model that takes one where its
  // own doesn't; no row while no model does.
  const songRow = (m: StoreMedia) => {
    if (m.kind !== "audio") return [];
    const own = classes.resolve("video", composer.video.model);
    const takers = offered(models.loaded("video"), own).filter((x) => x.caps.song);
    const model =
      takers.find((x) => x.id === own) ??
      takers.find((x) => x.id === choices.videoModel(m)) ??
      firstReady(takers);
    if (!model) return [];
    return [
      {
        id: "reference",
        label: "Reference in Composer",
        description: "Plays as a video's soundtrack.",
        icon: <Icon of={ImagePlus} />,
        onSelect: () =>
          compose(() => {
            switchKind("video");
            flush();
            if (model.id !== own) chooseModel(model);
            updateDraft({ song: [m.id], guideFrame: undefined });
          }),
      },
    ];
  };

  // Audio joins the audio draft as the voice to clone, on a model that clones one; no row while no
  // model does.
  const voiceRow = (m: StoreMedia) => {
    if (m.kind !== "audio") return [];
    const own = composer.audio.model;
    const takers = offered(models.loaded("audio"), own).filter((x) => x.caps.audioReferences);
    const model = takers.find((x) => x.id === own) ?? firstReady(takers);
    if (!model) return [];
    return [
      {
        id: "voice",
        label: "Clone Voice in Composer",
        description: "Speaks new words in its voice.",
        icon: <Icon of={Speech} />,
        onSelect: () =>
          compose(() => {
            switchKind("audio");
            flush();
            if (model.id !== own) chooseModel(model);
            addVoices([m], []);
          }),
      },
      {
        id: "save-voice",
        label: "Save Voice…",
        description: "Keeps it to clone again.",
        icon: <Icon of={AudioLines} />,
        onSelect: () => openVoice({ media: m.id, transcript: m.prompt }),
      },
    ];
  };

  /** The LoRAs picked in a menu, as the composer's draft takes them; without a pick the draft keeps its own. */
  const pickedLoras = (m: StoreMedia, menu: LoraMenu) => {
    const list = m.kind === "image" ? choices.pickedLoras(m, menu) : undefined;
    return list ? { loras: list.map((l) => ({ ...l, enabled: true })) } : {};
  };

  const recreateDraft = (m: StoreMedia) => {
    choices.noteFallback(m, "recreate");
    recreate(m);
    const id = choices.recreateModel(m);
    const found =
      id && id !== m.model && models.loaded(m.kind as MediaKind).find((x) => x.id === id);
    if (found) chooseModel(found);
  };

  const menus = {
    animate: useAnimateMenu(
      jobs,
      animating,
      suggestions,
      (m) => {
        choices.noteFallback(m, "animate");
        compose(() => {
          animate(m, suggestions.motionIdea(m));
          updateDraft({
            ...(choices.videoModel(m) && { model: choices.videoModel(m) }),
            ...pickedLoras(m, "animate"),
            seconds: choices.length(),
          });
        });
      },
      (m) => loraSetting(m, "animate"),
    ),
    upscale: useUpscaleMenu(jobs, options.keys === "viewer"),
    edit: useEditMenu({
      options,
      suggestions,
      templates: changeTemplates,
      writing,
      change: editChange,
      fix,
      loras: (m) => loraSetting(m, "edit"),
      editInComposer: (m) => {
        choices.noteFallback(m, "edit");
        const model = choices.editModel(m);
        compose(
          () =>
            void editPicture(m, model).then(
              () => updateDraft(pickedLoras(m, "edit")),
              referenceFailed,
            ),
        );
      },
      maskInComposer: (m, model) => {
        if (overViewer())
          return void setMasking({
            id: m.id,
            use: (mask) =>
              compose(
                () =>
                  void editPicture(m, model).then(
                    () => updateDraft({ mask, ...pickedLoras(m, "edit") }),
                    referenceFailed,
                  ),
              ),
          });
        const from = location.pathname + location.search;
        compose(
          () =>
            void askMask(
              () => editPicture(m, model, false),
              () => leave(() => navigate(from, { replace: true, scroll: false })),
            ).catch(referenceFailed),
        );
      },
      // Each in order; in the viewer a video gives the frame showing.
      referenceInComposer: (items) =>
        compose(
          () =>
            void (async () => {
              const { kind } = composer;
              for (const m of items) await addItemReference(m, options.frameAt?.(), kind);
            })().catch(referenceFailed),
        ),
    }),
    recreate: useRecreateMenu({
      jobs,
      loras: loraRows,
      suggestions,
      templates: changeTemplates,
      writing,
      change,
      compareSeeds: (m) =>
        compose(() => {
          recreateDraft(m);
          updateDraft({
            compare: {
              axis: "seed",
              values: [String(randomSeed()), String(randomSeed()), String(randomSeed())],
            },
          });
        }),
      recreateInComposer: (m) => compose(() => recreateDraft(m)),
      lorasInComposer: (m) => compose(() => takeLoras(m)),
      moreLikeThis: me.data?.access.features?.promptAssistant ? moreLikeThis : undefined,
      keys: options.keys === "viewer",
    }),
    // An item's menus list this as a row of its own, beside Add to Collection.
    discover: (m: StoreMedia): (MenuItem & { id: string })[] => [
      ...reviewRow(m),
      ...voiceRow(m),
      ...songRow(m),
      {
        id: "recipe",
        ...saveAsRecipe(
          { kind: m.kind, model: m.model, settings: m.settings },
          {
            use: (saved) => {
              const kind = m.kind as MediaKind;
              const model = models.loaded(kind).find((x) => x.id === saved.model);
              if (!model) return;
              switchKind(kind);
              flush();
              applyRecipe(saved, model);
              openComposer();
            },
          },
        ),
        disabled: !models.loaded(m.kind as MediaKind).some((x) => x.id === m.model),
      },
      {
        id: "discover-similar",
        label: "Similar",
        icon: <Icon of={ScanSearch} />,
        onSelect: () => findSimilar(m.kind, [m], m.title || "This Item"),
      },
    ],
  };

  return { menus, prepare: suggestions.prepare, want: suggestions.want };
}
