import { useNavigate } from "@solidjs/router";
import {
  Clapperboard,
  Compass,
  Eye,
  EyeOff,
  Flag,
  Maximize2,
  MessageSquare,
  PenLine,
  RefreshCw,
  Share,
  Star,
  Trash2,
  WandSparkles,
} from "lucide";
// Item actions in one order with one label everywhere: tile context menus, the viewer and the
// selection bar all build their menus here. Unavailable actions show greyed rather than hidden.
import { createSignal } from "solid-js";
import { toast } from "solid-sonner";
import type { JSONValue, StoreJob, StudioRequest } from "studio-web/types";

import { paramsOf, type Media } from "../../api/media";
import { useSubmit } from "../../queries/jobs";
import { useLibraryItems, useSaveItem } from "../../queries/library";
import {
  usePurge,
  useRating,
  useRestore,
  useSaveFrame,
  useTrash,
  useUpscalers,
  useVideoEdit,
} from "../../queries/media";
import { modelName, useModels } from "../../queries/models";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { chatAbout } from "../chat/links";
import { addReference, animate, recreate, updateDraft } from "../composer/draft";
import { viewerPath } from "../viewer/link";
import { openReport } from "../viewer/report";
import { openUpscaleCompare } from "../viewer/upscale";
import { askText, confirmDelete, openRename } from "./dialogs";
import { shareActions } from "./share";
import { setTransient } from "./state";

/** Reads a query's data only once it has some, so menus never wait on it. */
const ready = <T,>(q: { isSuccess: boolean; data: T | undefined }) =>
  q.isSuccess ? q.data : undefined;
/** Failures already show through the mutation cache's toast. */
export const noop = () => {};
/** Drops undefined fields, as the JSON request body would. */
const json = (v: object) => JSON.parse(JSON.stringify(v)) as JSONValue;
const MOTIONS = ["Slow Push In", "Drift Across", "Gentle Pull Back", "Orbit Left", "Handheld Walk"];
const VIDEO_EDITS = [
  ["Back & Forth", "boomerang"],
  ["Reverse", "reverse"],
  ["Slow Motion", "slow-motion"],
  ["Smooth Motion", "interpolate"],
];
const icon = (of: Parameters<typeof Icon>[0]["of"]) => <Icon of={of} />;

// The menus' own choices, kept for the session like studio-web's last-used picks.
const [length, setLength] = createSignal(5);
const [videoModel, setVideoModel] = createSignal("wan22");
const [editModel, setEditModel] = createSignal("qwen-image-edit");
const [engine, setEngine] = createSignal("seedvr2");

type Options = { onJob?: (job: StoreJob) => void; frameAt?: () => number };

export function useItemActions(options: Options = {}) {
  const navigate = useNavigate();
  const submit = useSubmit(),
    rating = useRating(),
    trash = useTrash(),
    restore = useRestore(),
    purge = usePurge(),
    saveItem = useSaveItem();
  const models = useModels(),
    upscalers = useUpscalers(),
    templates = useLibraryItems(() => "template");
  const share = shareActions(),
    videoEdit = useVideoEdit(),
    saveFrame = useSaveFrame();

  const run = (job: StudioRequest<"POST /api/jobs">) =>
    submit.mutate(job).then((j) => options.onJob?.(j), noop);
  const base = (m: Media) => {
    const p = paramsOf(m);
    return {
      prompt: m.prompt,
      aspectRatio: p.aspectRatio,
      steps: p.steps,
      guidance: p.guidance,
      negativePrompt: p.negativePrompt,
      loras: p.loras,
    };
  };
  const again = (m: Media, extra: Record<string, unknown> = {}) =>
    run({
      kind: m.kind,
      model: m.model,
      parentId: m.id,
      action: "recreate",
      request: json({ ...base(m), count: 1, ...extra }),
    });
  const edit = (m: Media, prompt: string) =>
    run({
      kind: "image",
      model: editModel(),
      parentId: m.id,
      action: "edit",
      request: { prompt, references: [m.id], count: 1 },
    });
  const motion = (m: Media, prompt: string) =>
    run({
      kind: "video",
      model: videoModel(),
      parentId: m.id,
      action: "animate",
      request: {
        prompt: `${prompt.toLowerCase()}, ${m.prompt}`,
        references: [m.id],
        seconds: length(),
        aspectRatio: paramsOf(m).aspectRatio ?? "",
      },
    });
  const upscale = (m: Media, scale: number) =>
    run({
      kind: m.kind,
      model: engine(),
      parentId: m.id,
      action: "upscale",
      request: { scale, references: [m.id] },
    });
  const compose = (fill: () => void) => {
    fill();
    navigate("/create");
  };
  const videoModels = () => (ready(models) ?? []).filter((x) => x.capabilities?.kind === "video");
  const lengths = () => {
    const l = videoModels().find((x) => x.id === videoModel())?.capabilities?.length;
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
    animate: (m: Media): MenuItem[] => [
      ...lengths().map((s, i) => ({
        section: i ? undefined : "Length",
        label: `${s} s`,
        checked: length() === s,
        onSelect: () => setLength(s),
      })),
      ...videoModels().map((x, i) => ({
        section: i ? undefined : "Model",
        label: x.name,
        checked: videoModel() === x.id,
        disabled: x.state === "stopped",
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
    edit: (m: Media): MenuItem[] =>
      m.kind === "video"
        ? [
            {
              label: "Save Frame as Image",
              onSelect: () =>
                saveFrame
                  .mutate({ id: m.id, at: options.frameAt?.() ?? 0 })
                  .then(() => toast("Frame saved to Images"), noop),
            },
            ...VIDEO_EDITS.map(([label, id]) => ({
              label,
              onSelect: () =>
                videoEdit.mutate({ id: m.id, edit: id }).then(() => toast(`${label} saved`), noop),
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
                checked: editModel() === x.id,
                onSelect: () => setEditModel(x.id),
              })),
            {
              divider: true,
              label: "Edit in Composer",
              onSelect: () => {
                const model = editModel();
                compose(() => {
                  addReference(m.id);
                  updateDraft({ model, prompt: "" });
                });
              },
            },
            { label: "Reference in Composer", onSelect: () => compose(() => addReference(m.id)) },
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
    recreate: (m: Media): MenuItem[] => [
      { label: "Run Again", disabled: !m.prompt, hint: "R", onSelect: () => again(m) },
      {
        label: "Same Seed",
        disabled: !m.prompt || !paramsOf(m).seed,
        onSelect: () => again(m, { seed: paramsOf(m).seed }),
      },
      { label: "Run 4 More", disabled: !m.prompt, onSelect: () => again(m, { count: 4 }) },
      { label: "Ask for a Change…", disabled: !m.prompt, onSelect: () => askChange(m) },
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
      { label: "Recreate in Composer", hint: "P", onSelect: () => compose(() => recreate(m)) },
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
    upscale: (m: Media): MenuItem[] => [
      { section: "Size", label: "2×", onSelect: () => upscale(m, 2) },
      { label: "4×", onSelect: () => upscale(m, 4) },
      ...(ready(upscalers) ?? []).map((e, i) => ({
        section: i ? undefined : "Model",
        label: e.id === "seedvr2" ? "SeedVR2" : "Real-ESRGAN",
        checked: engine() === e.id,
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
    ],
    discover: (m: Media): MenuItem[] => [
      {
        label: "More Like This",
        disabled: !m.prompt,
        onSelect: () => again(m, { count: 4, seed: undefined }),
      },
      {
        label: "More Like This Run",
        disabled: !m.setId,
        onSelect: () => narrow(m, { set: { id: m.setId, title: m.setTitle || "This Run" } }),
      },
      { label: "Similar", onSelect: () => narrow(m, { similar: { id: m.id, title: m.title } }) },
    ],
    share: share.menu,
  };

  const askChange = (m: Media) =>
    askText({
      title: "Ask for a Change",
      label: "Change",
      action: "Make Change",
      placeholder: "Make it night, keep the framing",
      long: true,
      run: (t) => (m.kind === "image" ? edit(m, t) : again(m, { prompt: `${m.prompt}, ${t}` })),
    });
  const narrow = (m: Media, t: Parameters<typeof setTransient>[1]) => {
    setTransient(m.kind as "image" | "video", t);
    navigate(m.kind === "video" ? "/videos" : "/images");
  };
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
  const savePerson = (m: Media, name: string) =>
    saveItem
      .mutate({
        kind: "person",
        id: slug(name),
        name,
        description: "",
        data: { images: [m.id] },
        uncensored: false,
        version: 1,
      })
      .then(() => toast(`Saved ${name}`), noop);
  const savePreset = (m: Media, name: string) =>
    saveItem
      .mutate({
        kind: "preset",
        id: slug(name),
        name,
        description: `${modelName(ready(models), m.model)} · ${paramsOf(m).aspectRatio ?? ""}`,
        data: json({ output: m.kind, model: m.model, ...base(m), cover: m.id }),
        uncensored: false,
        version: 1,
      })
      .then(() => toast(`Saved ${name}`), noop);

  const star = (m: Media) => rating.star(m);
  const hide = (m: Media) => {
    const on = m.verdict !== "dislike";
    rating.hide(m, on);
    if (on)
      toast("Hidden", {
        action: { label: "Undo", onClick: () => rating.hide({ ...m, verdict: "dislike" }, false) },
      });
  };
  const remove = (m: Media) =>
    m.deletedAt
      ? confirmDelete(1, () => purge.mutate(m.id), true)
      : confirmDelete(1, () =>
          trash.mutate(m.id).then(
            () =>
              toast("Moved to Trash", {
                action: { label: "Undo", onClick: () => restore.mutate(m.id) },
              }),
            noop,
          ),
        );

  /** Every action for one item, as the context menu and the viewer's More menu show them. */
  const all = (m: Media): MenuItem[] => [
    {
      label: "Animate",
      icon: icon(Clapperboard),
      disabled: m.kind !== "image",
      items: menus.animate(m),
    },
    { label: "Edit", icon: icon(WandSparkles), items: menus.edit(m) },
    { label: "Recreate", icon: icon(RefreshCw), items: menus.recreate(m) },
    { label: "Upscale", icon: icon(Maximize2), items: menus.upscale(m) },
    { label: "Discover", icon: icon(Compass), items: menus.discover(m) },
    { label: "Share", icon: icon(Share), items: menus.share(m) },
    {
      divider: true,
      label: m.verdict === "like" ? "Unstar" : "Star",
      icon: icon(Star),
      hint: "F",
      onSelect: () => star(m),
    },
    {
      label: m.verdict === "dislike" ? "Unhide" : "Hide",
      icon: icon(m.verdict === "dislike" ? Eye : EyeOff),
      hint: "D",
      onSelect: () => hide(m),
    },
    { label: "Report…", icon: icon(Flag), onSelect: () => openReport(m) },
    { divider: true, label: "Title & Notes…", icon: icon(PenLine), onSelect: () => openRename(m) },
    {
      label: "Chat About This",
      icon: icon(MessageSquare),
      onSelect: () => {
        chatAbout(m);
        navigate("/chat");
      },
    },
    m.deletedAt
      ? {
          divider: true,
          label: "Restore",
          icon: icon(RefreshCw),
          onSelect: () => restore.mutate(m.id),
        }
      : {
          divider: true,
          label: "Delete…",
          icon: icon(Trash2),
          danger: true,
          onSelect: () => remove(m),
        },
    ...(m.deletedAt
      ? [
          {
            label: "Delete Permanently…",
            icon: icon(Trash2),
            danger: true,
            onSelect: () => remove(m),
          },
        ]
      : []),
  ];

  return {
    menus,
    all,
    star,
    hide,
    remove,
    again,
    upscale,
    download: share.download,
    report: openReport,
  };
}
