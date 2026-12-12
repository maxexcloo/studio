import { useNavigate } from "@solidjs/router";

import type { StoreMedia } from "../../api/types.gen";
import { useMoreLikeThis, useSaveFrame, useUpscalers, useVideoEdit } from "../../queries/edits";
import { useCancel, useQueueJobs } from "../../queries/jobs";
import { useLibraryItems } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import type { MenuItem } from "../../ui/menu";
import { addItemReference, animate, recreate, updateDraft } from "../composer/draft";
import { useRecreateWithAI } from "../composer/write-recreation";
import { drafts, requestChange, useChangeWriter } from "../viewer/change";
import { viewerPath } from "../viewer/link";
import { useAnimateMenu } from "./animate-menu";
import { askText } from "./dialogs";
import {
  noop,
  setCount,
  setEditModel,
  useItemChoices,
  type Options,
  type useItemJobs,
} from "./item-jobs";
import { useItemSaves } from "./item-saves";
import { instruction, ready, useStyleChoices } from "./menu-parts";
import { shareActions } from "./share";
import { useUpscaleMenu } from "./upscale-menu";

const COUNTS = [1, 2, 3, 4, 5, 6, 7, 8];
const VIDEO_EDITS = [
  ["Back & Forth", "boomerang"],
  ["Reverse", "reverse"],
  ["Slow Motion", "slow-motion"],
  ["Smooth Motion", "interpolate"],
];

/** The submenus of an item's actions: Animate, Edit, Recreate, Upscale, Discover and Share. */
export function useItemMenus(options: Options, jobs: ReturnType<typeof useItemJobs>) {
  const { again, base, edit } = jobs;
  const navigate = useNavigate();
  const me = useMe(),
    writer = useChangeWriter();
  const choices = useItemChoices();
  const models = useModels(),
    styles = useStyleChoices();
  const share = shareActions(),
    videoEdit = useVideoEdit(),
    saveFrame = useSaveFrame(),
    more = useMoreLikeThis();
  const compose = (fill: () => void) => {
    fill();
    navigate("/create");
  };
  const ai = useRecreateWithAI();
  const sameKind = (m: StoreMedia) =>
    (ready(models) ?? []).filter(
      (x) => x.capabilities?.kind === m.kind && x.id !== m.model && x.state !== "parked",
    );

  const menus = {
    animate: useAnimateMenu(jobs, (m) => compose(() => animate(m))),
    upscale: useUpscaleMenu(jobs),
    edit: (m: StoreMedia): MenuItem[] =>
      m.kind === "video"
        ? [
            {
              label: "Save Frame as Image",
              onSelect: () =>
                saveFrame.mutate({ id: m.id, at: options.frameAt?.() ?? 0 }).catch(noop),
            },
            ...VIDEO_EDITS.map(([label, id]) => ({
              label,
              onSelect: () => videoEdit.mutate({ id: m.id, edit: id }).catch(noop),
            })),
          ]
        : [
            ...[...styles("edit"), ...styles("improve")].map((t, i) => ({
              section: i ? undefined : "Changes",
              label: t.name,
              onSelect: () => edit(m, instruction(t)),
            })),
            {
              divider: true,
              label: "Ask for a Change…",
              onSelect: () => askChange(m),
            },
            ...(ready(models) ?? [])
              .filter((x) => x.capabilities?.edit)
              .map((x, i) => ({
                section: i ? undefined : "Model",
                label: modelName(ready(models), x.id),
                checked: choices.editModel() === x.id,
                onSelect: () => setEditModel(x.id),
              })),
            {
              divider: true,
              label: "Edit in Composer",
              onSelect: () => {
                const model = choices.editModel();
                compose(() => {
                  void addItemReference(m);
                  updateDraft({ model, prompt: "" });
                });
              },
            },
            {
              label: "Reference in Composer",
              onSelect: () => compose(() => addItemReference(m)),
            },
            {
              label: "Save Person…",
              onSelect: () =>
                askText({
                  title: "Save Person",
                  label: "Name",
                  action: "Save",
                  placeholder: "Maya",
                  hint: "People keep a face or look you can reference by name.",
                  run: (name) => savePerson(m, name),
                }),
            },
          ],
    recreate: (m: StoreMedia): MenuItem[] => [
      ...COUNTS.map((n, i) => ({
        section: i ? undefined : "Count",
        label: String(n),
        checked: choices.count() === n,
        onSelect: () => setCount(n),
      })),
      {
        divider: true,
        label: "Run Again",
        disabled: !m.prompt,
        hint: "R",
        onSelect: () => again(m),
      },
      {
        label: "Same Seed",
        disabled: !m.prompt || !m.settings.seed,
        onSelect: () => again(m, { seed: m.settings.seed }),
      },
      ...(sameKind(m).length
        ? [
            {
              label: "Recreate On",
              disabled: !m.prompt,
              items: sameKind(m).map((x) => ({
                label: x.name,
                onSelect: () => again(m, {}, x.id),
              })),
            },
          ]
        : []),
      {
        label: "Ask for a Change…",
        disabled: !m.prompt,
        onSelect: () => askChange(m),
      },
      ...(m.kind === "image" && !m.prompt.trim() && hasPlugin(me, "chat") && ai.available()
        ? [
            {
              divider: true,
              label: "Recreate with AI",
              items: [
                { label: "Prompt Only", onSelect: () => ai.run(m, false) },
                { label: "Prompt & Image", onSelect: () => ai.run(m, true) },
              ],
            },
          ]
        : []),
      ...(hasPlugin(me, "compare")
        ? [
            {
              divider: true,
              label: "Compare in Composer",
              disabled: !m.prompt,
              onSelect: () =>
                compose(() => {
                  recreate(m);
                  updateDraft({
                    compare: { axis: "seed", values: ["", "", ""] },
                  });
                }),
            },
          ]
        : []),
      {
        divider: !hasPlugin(me, "compare"),
        label: "Recreate in Composer",
        hint: "P",
        onSelect: () => compose(() => recreate(m)),
      },
      {
        label: "Save as Preset…",
        disabled: !m.prompt,
        onSelect: () =>
          askText({
            title: "Save as Preset",
            label: "Name",
            action: "Save",
            initial: m.title,
            run: (name) => savePreset(m, name),
          }),
      },
    ],
    discover: (m: StoreMedia): MenuItem[] => [
      {
        label: "More Like This",
        disabled: !m.prompt || !writer() || !hasPlugin(me, "chat"),
        onSelect: () => more.mutate({ id: m.id, model: writer()! }),
      },
    ],
    share: share.menu,
  };

  // The assistant writes the change; with Review Prompt on its proposal waits in the viewer's prompt.
  const change = (m: StoreMedia, t: string) => {
    const model = writer();
    if (!model || !hasPlugin(me, "chat"))
      return m.kind === "image" ? edit(m, t) : again(m, { prompt: `${m.prompt}, ${t}` });
    void requestChange(m, t, model).then((out) => {
      if (!out) return;
      drafts.set(m.id, { text: out.text, proposal: out.proposal });
      navigate(viewerPath(m));
    }, noop);
  };
  const askChange = (m: StoreMedia) =>
    askText({
      title: "Ask for a Change",
      label: "Change",
      action: "Make Change",
      placeholder: "Make it night, keep the framing",
      long: true,
      run: (t) => change(m, t),
    });
  const { savePerson, savePreset } = useItemSaves(base);
  return { menus, change, download: share.download };
}
