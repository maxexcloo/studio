import { useNavigate } from "@solidjs/router";
import type { StoreMedia } from "studio-web/types";

import { useSaveFrame, useUpscalers, useVideoEdit } from "../../queries/edits";
import { useCancel, useQueueJobs } from "../../queries/jobs";
import { useLibraryItems } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import type { MenuItem } from "../../ui/menu";
import { addItemReference, animate, recreate, updateDraft } from "../composer/draft";
import { useRecreateWithAI } from "../composer/write-recreation";
import { drafts, requestChange, useChangeWriter } from "../viewer/change";
import { viewerPath } from "../viewer/link";
import { openUpscaleCompare } from "../viewer/upscale";
import { askText } from "./dialogs";
import {
  noop,
  setEditModel,
  setEngine,
  setLength,
  setVideoModel,
  useItemChoices,
  type Options,
  type useItemJobs,
} from "./item-jobs";
import { useItemSaves } from "./item-saves";
import { shareActions } from "./share";
import { setTransient } from "./state";

/** Reads a query's data only once it has some, so menus never wait on it. */
const ready = <T,>(q: { isSuccess: boolean; data: T | undefined }) =>
  q.isSuccess ? q.data : undefined;
const MOTIONS = ["Slow Push In", "Drift Across", "Gentle Pull Back", "Orbit Left", "Handheld Walk"];
const VIDEO_EDITS = [
  ["Back & Forth", "boomerang"],
  ["Reverse", "reverse"],
  ["Slow Motion", "slow-motion"],
  ["Smooth Motion", "interpolate"],
];

/** The submenus of an item's actions: Animate, Edit, Recreate, Upscale, Discover and Share. */
export function useItemMenus(options: Options, jobs: ReturnType<typeof useItemJobs>) {
  const { again, base, edit, motion, upscale } = jobs;
  const navigate = useNavigate();
  const me = useMe(),
    writer = useChangeWriter();
  const choices = useItemChoices();
  const models = useModels(),
    upscalers = useUpscalers(),
    templates = useLibraryItems(() => "styles");
  const queue = useQueueJobs(),
    cancel = useCancel();
  // An upscale of this item that is waiting or running.
  const running = (m: StoreMedia) =>
    (queue.isSuccess ? (queue.data ?? []) : []).find(
      (j) =>
        j.action === "upscale" &&
        j.parentId === m.id &&
        (j.status === "queued" || j.status === "running"),
    );
  const share = shareActions(),
    videoEdit = useVideoEdit(),
    saveFrame = useSaveFrame();
  const compose = (fill: () => void) => {
    fill();
    navigate("/create");
  };
  const ai = useRecreateWithAI();
  const videoModels = () => (ready(models) ?? []).filter((x) => x.capabilities?.kind === "video");
  const lengths = () => {
    const l = videoModels().find((x) => x.id === choices.videoModel())?.capabilities?.length;
    return [3, 5, 8, 10].filter(
      (s) => !l || (s * l.fps >= l.minFrames && s * l.fps <= l.maxFrames),
    );
  };
  const enabledTemplates = (type: string) =>
    (ready(templates) ?? []).filter(
      (t) =>
        (t.data as { type?: string; enabled?: boolean }).type === type &&
        (t.data as { enabled?: boolean }).enabled,
    );
  const instruction = (t: { data: unknown }) => (t.data as { instruction: string }).instruction;

  const menus = {
    animate: (m: StoreMedia): MenuItem[] => [
      ...[0, ...lengths()].map((s, i) => ({
        section: i ? undefined : "Length",
        label: s ? `${s} s` : "Auto",
        checked: choices.length() === s,
        onSelect: () => setLength(s),
      })),
      ...videoModels().map((x, i) => ({
        section: i ? undefined : "Model",
        label: x.name,
        checked: choices.videoModel() === x.id,
        disabled: x.state === "parked",
        onSelect: () => setVideoModel(x.id),
      })),
      ...[
        ...MOTIONS.map((label) => ({ label, prompt: label })),
        ...enabledTemplates("animate").map((t) => ({ label: t.name, prompt: instruction(t) })),
      ].map((x, i) => ({
        section: i ? undefined : "Motion",
        label: x.label,
        onSelect: () => motion(m, x.prompt),
      })),
      {
        divider: true,
        label: "Custom…",
        onSelect: () =>
          askText({
            title: "Animate",
            label: "Motion",
            action: "Animate",
            placeholder: "The camera rises over the treeline",
            long: true,
            run: (t) => motion(m, t),
          }),
      },
      { label: "Animate in Composer", onSelect: () => compose(() => animate(m)) },
    ],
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
            ...[...enabledTemplates("edit"), ...enabledTemplates("improve")].map((t, i) => ({
              section: i ? undefined : "Changes",
              label: t.name,
              onSelect: () => edit(m, instruction(t)),
            })),
            { divider: true, label: "Ask for a Change…", onSelect: () => askChange(m) },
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
            { label: "Reference in Composer", onSelect: () => compose(() => addItemReference(m)) },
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
      { label: "Run Again", disabled: !m.prompt, hint: "R", onSelect: () => again(m) },
      {
        label: "Same Seed",
        disabled: !m.prompt || !m.settings.seed,
        onSelect: () => again(m, { seed: m.settings.seed }),
      },
      { label: "Run 4 More", disabled: !m.prompt, onSelect: () => again(m, { count: 4 }) },
      { label: "Ask for a Change…", disabled: !m.prompt, onSelect: () => askChange(m) },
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
                  updateDraft({ compare: { axis: "seed", values: ["", "", ""] } });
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
    upscale: (m: StoreMedia): MenuItem[] => [
      { section: "Size", label: "2×", onSelect: () => upscale(m, 2) },
      { label: "4×", onSelect: () => upscale(m, 4) },
      ...(ready(upscalers) ?? []).map((e, i) => ({
        section: i ? undefined : "Model",
        label: e.id === "seedvr2" ? "SeedVR2" : "Real-ESRGAN",
        checked: choices.engine(m.kind === "video") === e.id,
        disabled: m.kind === "video" && !e.videos,
        onSelect: () => setEngine(e.id),
      })),
      {
        divider: true,
        label: "Show Upscale",
        disabled: !m.upscaleId,
        onSelect: () => navigate(viewerPath({ id: m.upscaleId!, kind: m.kind })),
      },
      { label: "Compare Upscale", disabled: !m.upscaleId, onSelect: () => openUpscaleCompare(m) },
      {
        label: "Stop Upscale",
        disabled: !running(m),
        onSelect: () => void cancel.mutate(running(m)!.id),
      },
    ],
    discover: (m: StoreMedia): MenuItem[] => [
      {
        label: "More Like This",
        disabled: !m.prompt,
        onSelect: () => again(m, { count: 4, seed: undefined }),
      },
      {
        label: "More Like This Run",
        disabled: !m.setId,
        onSelect: () =>
          m.setId && narrow(m, { set: { id: m.setId, title: m.setTitle || "This Run" } }),
      },
      { label: "Similar", onSelect: () => narrow(m, { similar: { id: m.id, title: m.title } }) },
    ],
    share: share.menu,
  };

  const askChange = (m: StoreMedia) =>
    askText({
      title: "Ask for a Change",
      label: "Change",
      action: "Make Change",
      placeholder: "Make it night, keep the framing",
      long: true,
      run: (t) => {
        const model = writer();
        if (!model || !hasPlugin(me, "chat"))
          return m.kind === "image" ? edit(m, t) : again(m, { prompt: `${m.prompt}, ${t}` });
        // The assistant writes the change; with Review Prompt on its proposal waits in the viewer's prompt.
        void requestChange(m, t, model).then((out) => {
          if (!out) return;
          drafts.set(m.id, { text: out.text, proposal: out.proposal });
          navigate(viewerPath(m));
        }, noop);
      },
    });
  const narrow = (m: StoreMedia, t: Parameters<typeof setTransient>[1]) => {
    setTransient(m.kind as "image" | "video", t);
    navigate(m.kind === "video" ? "/videos" : "/images");
  };
  const { savePerson, savePreset } = useItemSaves(base);
  return { menus, download: share.download };
}
