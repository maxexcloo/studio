import { useLocation, useNavigate } from "@solidjs/router";
import { ScanSearch, Sparkles } from "lucide";

import { api } from "../../api/client";
import type { StoreMedia } from "../../api/types.gen";
import { leave } from "../../lib/back";
import { ready } from "../../queries/client";
import { useAssistantModel, useTemplates } from "../../queries/composer";
import { useMoreLikeThis } from "../../queries/edits";
import { hasPlugin, useMe } from "../../queries/settings";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { toast } from "../../ui/toast";
import {
  addItemReference,
  animate,
  editPicture,
  recreate,
  referenceFailed,
  takeLoras,
  updateDraft,
} from "../composer/draft";
import { askMask } from "../composer/mask-ask";
import { proposeChange, queueChange, useReviewFirst, type ChangeAsk } from "../viewer/change";
import { useAnimateMenu, useAnimateRun } from "./animate-menu";
import { useEditMenu, useEditSettings } from "./edit-menu";
import { useItemChoices, whileWriting, type Options, type useItemJobs } from "./item-jobs";
import { useRecreateMenu, useRecreateSettings } from "./recreate-menu";
import { reviewPrompt } from "./review-prompt";
import { GALLERIES, showSimilar, type Kind } from "./state";
import { itemContext, useSuggestions } from "./suggestions";
import { useUpscaleMenu } from "./upscale-menu";

/**
 * A prompt with a change added: at the end of an H3 prompt's description, ahead of its sound
 * sections, else at its end.
 */
const withChange = (prompt: string, change: string) => {
  const at = prompt.indexOf("\noverall_soundscape:");
  return at < 0
    ? `${prompt}, ${change}`
    : `${prompt.slice(0, at).trimEnd()} ${change}${prompt.slice(at)}`;
};

/**
 * The submenus of an item's actions: Animate, Edit, Recreate, Upscale and Discover, one
 * definition for tiles, the viewer, the selection and Dream's deck. `want` asks for an item's
 * suggestions as its Animate, Edit or Recreate menu is about to open.
 */
export function useItemMenus(options: Options, jobs: ReturnType<typeof useItemJobs>) {
  const { again, edit, rerun, writing } = jobs;
  const navigate = useNavigate(),
    location = useLocation();
  const me = useMe(),
    writer = useAssistantModel(),
    review = useReviewFirst(),
    choices = useItemChoices(),
    editing = useEditSettings(),
    recreating = useRecreateSettings(),
    templates = useTemplates("change");
  const more = useMoreLikeThis();
  const compose = (fill: () => void) => {
    fill();
    options.onCompose?.();
    navigate("/create");
  };

  const contextOf = (m: StoreMedia) => itemContext(m.id) || undefined;
  // The assistant writes the change; with Review Prompt on, or for a video, its
  // proposal opens for review and runs as it stands.
  const change = (m: StoreMedia, ask: ChangeAsk) => {
    const model = writer();
    if (!model || !hasPlugin(me, "chat")) {
      if (!("change" in ask)) return;
      return m.kind === "image"
        ? edit(m, ask.change)
        : again(m, { prompt: withChange(m.prompt, ask.change) });
    }
    const context = contextOf(m);
    if (!review.first() && m.kind === "image")
      return void whileWriting(
        m.id,
        "recreate",
        queueChange(m, ask, model, choices.count(m), context),
      );
    reviewPrompt({
      kind: m.kind,
      write: () => proposeChange(m, ask, model, context),
      run: (prompt) => again(m, { prompt, seed: m.settings.seed, enhance: "off" }),
      settings: () => recreating(m),
    });
  };
  // An edit the assistant writes runs on the Edit menu's model, keeping the image; with Review
  // Prompt on, its proposal opens for review first.
  const editChange = (m: StoreMedia, ask: ChangeAsk) => {
    const model = writer();
    if (!model || !hasPlugin(me, "chat")) return "change" in ask && edit(m, ask.change);
    if (review.first())
      return reviewPrompt({
        kind: "image",
        write: () =>
          proposeChange(m, ask, model, contextOf(m), { generationModel: choices.editModel(m) }),
        run: (prompt) => edit(m, prompt),
        settings: editing,
      });
    void whileWriting(
      m.id,
      "edit",
      api.request("POST /api/plugins/chat/edit", {
        body: {
          ...ask,
          context: contextOf(m),
          id: m.id,
          mode: "edit",
          model,
          generationModel: choices.editModel(m),
        },
      }),
    ).then(
      (r) => r.jobs?.[0] && options.onJob?.(r.jobs[0]),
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

  const menus = {
    animate: useAnimateMenu(jobs, animating, suggestions, (m) =>
      compose(() => {
        animate(m, suggestions.motionIdea(m));
        updateDraft({
          ...(choices.videoModel(m) && { model: choices.videoModel(m) }),
          seconds: choices.length(),
        });
      }),
    ),
    upscale: useUpscaleMenu(jobs, options.keys === "viewer"),
    edit: useEditMenu({
      options,
      suggestions,
      templates: changeTemplates,
      writing,
      change: editChange,
      editInComposer: (m) => {
        const model = choices.editModel(m);
        compose(() => void editPicture(m, model).catch(referenceFailed));
      },
      maskInComposer: (m, model) => {
        const from = location.pathname + location.search;
        compose(
          () =>
            void askMask(
              () => editPicture(m, model, false),
              () => leave(() => navigate(from, { replace: true, scroll: false })),
            ).catch(referenceFailed),
        );
      },
      // In the viewer a video gives the frame showing.
      referenceInComposer: (m) =>
        compose(() => void addItemReference(m, options.frameAt?.()).catch(referenceFailed)),
    }),
    recreate: useRecreateMenu({
      jobs,
      suggestions,
      templates: changeTemplates,
      writing,
      change,
      compare: (m) =>
        compose(() => {
          recreate(m);
          updateDraft({ compare: { axis: "seed", values: ["", "", ""] } });
        }),
      recreateInComposer: (m) => compose(() => recreate(m)),
      lorasInComposer: (m) => compose(() => takeLoras(m)),
      keys: options.keys === "viewer",
    }),
    // The context menu lists these in its own rows, so it leaves the run's out to fit a desktop.
    discover: (m: StoreMedia, run = true): MenuItem[] => [
      ...(hasPlugin(me, "chat")
        ? [
            rerun(
              m,
              {
                label: "More Like This",
                description: "Queues new ideas written from this result.",
                icon: <Icon of={Sparkles} />,
                disabled: !m.prompt || !writer(),
              },
              (generationModel) => more.mutate({ id: m.id, model: writer()!, generationModel }),
            ),
            ...(run && m.setId
              ? [
                  rerun(
                    m,
                    {
                      label: "More Like This Run",
                      description: "Queues new ideas written from the whole run.",
                      icon: <Icon of={Sparkles} />,
                      disabled: !m.prompt || !writer(),
                    },
                    (generationModel) =>
                      more.mutate({ id: m.id, model: writer()!, generationModel, scope: "set" }),
                  ),
                ]
              : []),
          ]
        : []),
      {
        label: "Similar",
        description: "Shows the gallery items that look most like it.",
        icon: <Icon of={ScanSearch} />,
        // Asked first, so a gallery without an embedding model says so instead of failing to list.
        onSelect: () =>
          void api
            .request("GET /api/media", {
              query: { kind: m.kind, similar: String(m.id), limit: "1" },
            })
            .then(
              () => {
                showSimilar(m);
                navigate(GALLERIES[m.kind as Kind]);
              },
              (e) => toast.error(e instanceof Error ? e.message : "Couldn't find similar items."),
            ),
      },
    ],
  };

  return { menus, prepare: suggestions.prepare, want: suggestions.want };
}
