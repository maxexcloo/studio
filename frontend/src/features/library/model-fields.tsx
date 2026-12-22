import { For, Match, Show, Switch } from "solid-js";

import { desktop } from "../../lib/viewport";
import { useModels } from "../../queries/models";
import { Labelled } from "../../ui/group";
import { Select } from "../../ui/select";
import { TextArea, TextField } from "../../ui/text-field";
import { rebalanceLabel } from "../composer/profile";
import { ModelCard } from "./model-card";
import { type RecordData } from "./parts";

type Defaults = Record<string, string | number | boolean | undefined>;
const FORMATS = [
  { value: "", label: "Default" },
  { value: "jpeg", label: "JPEG" },
  { value: "png", label: "PNG" },
  { value: "webp", label: "WebP" },
];
const BACKGROUNDS = [
  { value: "", label: "Default" },
  { value: "auto", label: "Auto" },
  { value: "opaque", label: "Opaque" },
  { value: "transparent", label: "Transparent" },
];
const TEXT = [
  ["size", "Size", "Default"],
  ["sampler", "Sampler", "Default"],
  ["scheduler", "Scheduler", "Default"],
  ["quality", "Quality", "Default"],
] as const;
const NUMBERS = [
  ["num_inference_steps", "Steps"],
  ["guidance_scale", "Guidance"],
  ["true_cfg_scale", "True CFG"],
  ["seed", "Seed"],
] as const;

/** A model record: the request defaults Studio applies; Radiance's own defaults stay where a field is empty. */
export function ModelFields(props: {
  id: string;
  data: RecordData;
  set: (patch: Partial<RecordData>) => void;
}) {
  const defaults = () => (props.data.defaults ?? {}) as Defaults;
  const put = (key: string, value: Defaults[string]) => {
    const next = { ...defaults(), [key]: value };
    if (value === undefined || value === "") delete next[key];
    props.set({
      defaults: Object.keys(next).length ? (next as RecordData["defaults"]) : undefined,
    });
  };
  const trim = () => {
    const cur = defaults();
    let changed = false;
    const next: Defaults = {};
    for (const [k, v] of Object.entries(cur)) {
      if (typeof v === "string") {
        const t = v.trim();
        if (t !== v) changed = true;
        if (t) next[k] = t;
      } else if (v !== undefined) next[k] = v;
    }
    if (changed)
      props.set({
        defaults: Object.keys(next).length ? (next as RecordData["defaults"]) : undefined,
      });
  };
  const number = (key: string, v: string) => put(key, v.trim() === "" ? undefined : Number(v));
  const models = useModels();
  const model = () => models.data?.find((m) => m.id === props.id);
  const caps = () => model()?.capabilities;
  const kind = () => {
    const capKind = caps()?.kind;
    if (props.data.kind === "chat" || capKind === "chat") return "chat";
    if (props.data.kind === "audio" || capKind === "audio") return "audio";
    if (props.data.kind === "video" || capKind === "video") return "video";
    return "image";
  };
  // Off, On or a preset's name, as the model's card lists them.
  const rebalances = () => [
    { value: "", label: "Default" },
    ...(caps()?.rebalance ?? []).map((v) => ({
      value: String(v),
      label: rebalanceLabel(v),
    })),
  ];
  const music = () => caps()?.audioKind === "music";
  const grid = () => ["grid gap-3", desktop() && "grid-cols-2"];
  return (
    <>
      <ModelCard id={props.id} />
      <Switch>
        <Match when={kind() === "chat"}>
          <p class="text-sm text-muted">Chat models have no generation defaults.</p>
        </Match>
        <Match when={kind() === "audio"}>
          <div class="space-y-3" onFocusOut={trim}>
            <p class="label">Generation Defaults</p>
            <p class="-mt-2 text-xs text-muted">
              Used when a request doesn't set them. An empty field leaves the model's own.
            </p>
            <div class={grid()}>
              <Show when={(caps()?.maxSeconds ?? 0) > 0}>
                <TextField
                  label="Seconds"
                  inputmode="numeric"
                  placeholder="Auto"
                  value={String(defaults().seconds ?? "")}
                  onChange={(v) => number("seconds", v)}
                />
              </Show>
              <Show when={caps()?.voice || caps()?.voiceLibrary}>
                <TextField
                  label="Voice"
                  placeholder="Default"
                  value={String(defaults().voice ?? "")}
                  onChange={(v) => put("voice", v)}
                />
              </Show>
              <TextField
                label="Seed"
                inputmode="numeric"
                value={String(defaults().seed ?? "")}
                onChange={(v) => number("seed", v)}
              />
            </div>
            <Show when={caps()?.instructions}>
              <Labelled label={music() ? "Style" : "Instructions"}>
                <TextArea
                  label={music() ? "Style" : "Instructions"}
                  rows={2}
                  placeholder={music() ? "Genre, mood, instruments…" : "How it's spoken…"}
                  value={String(defaults().instructions ?? "")}
                  onChange={(v) => put("instructions", v)}
                />
              </Labelled>
            </Show>
          </div>
        </Match>
        <Match when={true}>
          <div class="space-y-3" onFocusOut={trim}>
            <p class="label">Generation Defaults</p>
            <p class="-mt-2 text-xs text-muted">
              Used when a request doesn't set them. An empty field leaves the model's own.
            </p>
            <div class={grid()}>
              <For each={TEXT}>
                {([key, label, placeholder]) => (
                  <TextField
                    label={label}
                    placeholder={(key === "size" && caps()?.defaultSize) || placeholder}
                    value={String(defaults()[key] ?? "")}
                    onChange={(v) => put(key, v)}
                  />
                )}
              </For>
              <For each={NUMBERS}>
                {([key, label]) => (
                  <TextField
                    label={label}
                    inputmode="numeric"
                    placeholder={
                      key === "num_inference_steps" ? String(caps()?.defaultSteps ?? "") : undefined
                    }
                    readOnly={key === "num_inference_steps" && !!caps()?.fixedSteps}
                    value={
                      key === "num_inference_steps" && caps()?.fixedSteps
                        ? String(caps()!.fixedSteps)
                        : String(defaults()[key] ?? "")
                    }
                    onChange={(v) => number(key, v)}
                  />
                )}
              </For>
              <Show
                when={kind() !== "video"}
                fallback={
                  <>
                    <TextField
                      label="Seconds"
                      inputmode="numeric"
                      value={String(defaults().seconds ?? "")}
                      onChange={(v) => number("seconds", v)}
                    />
                    <Show when={caps()?.latentUpscale}>
                      {(most) => (
                        <>
                          <TextField
                            label="Latent Upscale"
                            placeholder={`1 to ${most()}`}
                            value={String(defaults().latent_upscale ?? "")}
                            onChange={(v) => number("latent_upscale", v)}
                          />
                          <TextField
                            label="Refine Steps"
                            inputmode="numeric"
                            placeholder={String(caps()?.refineSteps ?? "")}
                            value={String(defaults().upscale_refine_steps ?? "")}
                            onChange={(v) => number("upscale_refine_steps", v)}
                          />
                        </>
                      )}
                    </Show>
                  </>
                }
              >
                <Labelled label="Format">
                  <Select
                    label="Format"
                    value={String(defaults().output_format ?? "")}
                    options={FORMATS}
                    onChange={(v) => put("output_format", v)}
                  />
                </Labelled>
                <Show when={caps()?.transparent || defaults().background !== undefined}>
                  <Labelled label="Background">
                    <Select
                      label="Background"
                      value={String(defaults().background ?? "")}
                      options={BACKGROUNDS}
                      onChange={(v) => put("background", v)}
                    />
                  </Labelled>
                </Show>
                <Show when={caps()?.rebalance}>
                  <Labelled label="Rebalance">
                    <Select
                      label="Rebalance"
                      value={String(defaults().rebalance ?? "")}
                      options={rebalances()}
                      onChange={(v) =>
                        put(
                          "rebalance",
                          caps()?.rebalance?.find((r) => String(r) === v) as Defaults[string],
                        )
                      }
                    />
                  </Labelled>
                </Show>
              </Show>
            </div>
            <Labelled label="Negative Prompt">
              <TextArea
                label="Negative Prompt"
                rows={2}
                value={String(defaults().negative_prompt ?? "")}
                onChange={(v) => put("negative_prompt", v)}
              />
            </Labelled>
          </div>
        </Match>
      </Switch>
    </>
  );
}
