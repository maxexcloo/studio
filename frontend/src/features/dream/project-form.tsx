import { Sparkles, Undo2 } from "lucide";
import { createSignal, Show } from "solid-js";
import { toast } from "solid-sonner";

import type { DreamConstraints, DreamProject } from "../../api/types.gen";
import { suggestAvoid, useSaveProject } from "../../queries/dream-projects";
import { useLibraryItems } from "../../queries/library";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { DialogFooter } from "../../ui/modal";
import { Select } from "../../ui/select";
import { Sheet } from "../../ui/sheet";
import { SwitchRow } from "../../ui/switch";
import { TextArea, TextField } from "../../ui/text-field";
import { ProjectLimits } from "./project-limits";

type Form = {
  name: string;
  description: string;
  styles: string;
  avoid: string;
  animationTheme: string;
  person: string;
  favoured: boolean;
  constraints: DreamConstraints;
  loras: string[];
};
const NONE = "No One";
const blank: Form = {
  name: "",
  description: "",
  styles: "",
  avoid: "",
  animationTheme: "",
  person: NONE,
  favoured: false,
  constraints: {},
  loras: [],
};
const formOf = (p?: DreamProject): Form =>
  p
    ? {
        name: p.name,
        description: p.brief.description,
        styles: p.brief.styles ?? "",
        avoid: p.brief.avoid ?? "",
        animationTheme: p.animationTheme ?? "",
        person: p.person || NONE,
        favoured: p.favoured,
        constraints: p.constraints,
        loras: p.brief.loras ?? [],
      }
    : blank;

/** New Project and Edit Project. Brief and styles are text for generation models, so American English. */
export function ProjectForm(props: { project?: DreamProject | "new"; onClose: () => void }) {
  const existing = () => (props.project === "new" ? undefined : props.project);
  const [form, setForm] = createSignal<Form>(() => formOf(existing()));
  const [before, setBefore] = createSignal<string>();
  const [busy, setBusy] = createSignal(false);
  const people = useLibraryItems(() => "people");
  const save = useSaveProject();
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const suggest = async () => {
    setBusy(true);
    const text = await suggestAvoid(form().description)
      .catch((e: Error) => void toast.error(e.message))
      .finally(() => setBusy(false));
    if (text === undefined) return;
    setBefore(form().avoid);
    set({ avoid: text });
  };
  const submit = () => {
    const f = form(),
      p = existing();
    save.mutate({
      id: p?.id,
      input: {
        name: f.name.trim(),
        enabled: p?.enabled ?? true,
        favoured: f.favoured,
        animationTheme: f.animationTheme || undefined,
        person: f.person === NONE ? undefined : f.person,
        brief: { description: f.description, styles: f.styles, avoid: f.avoid, loras: f.loras },
        constraints: f.constraints,
        localTaste: p?.localTaste,
        version: p?.version,
      },
    });
    props.onClose();
  };
  return (
    <Sheet
      open={!!props.project}
      onOpenChange={(open) => !open && props.onClose()}
      title={existing() ? "Edit Project" : "New Project"}
      placement="right"
      tall
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button disabled={!form().name.trim() || !form().description.trim()} onClick={submit}>
            Save
          </Button>
        </DialogFooter>
      }
    >
      <div class="space-y-4">
        <TextField
          label="Name"
          value={form().name}
          onChange={(name) => set({ name })}
          placeholder="Coastal Light"
        />
        <label class="block space-y-1.5">
          <span class="label">Brief</span>
          <TextArea
            label="Brief"
            value={form().description}
            onChange={(description) => set({ description })}
            rows={3}
            placeholder="What Dream should explore"
            class="text-sm pointer-coarse:text-base"
          />
        </label>
        <TextField
          label="Styles"
          value={form().styles}
          onChange={(styles) => set({ styles })}
          placeholder="soft haze, muted film tones"
        />
        <div class="space-y-1.5">
          <div class="flex items-center gap-1">
            <span class="label flex-1">Avoid</span>
            <Show when={before() !== undefined}>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  set({ avoid: before()! });
                  setBefore(undefined);
                }}
              >
                <Icon of={Undo2} />
                Undo
              </Button>
            </Show>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy() || !form().description.trim()}
              onClick={() => void suggest()}
            >
              <Icon of={Sparkles} />
              {busy() ? "Suggesting…" : "AI Suggest"}
            </Button>
          </div>
          <TextArea
            label="Avoid"
            value={form().avoid}
            onChange={(avoid) => set({ avoid })}
            rows={2}
            placeholder="people, text"
            class="text-sm pointer-coarse:text-base"
          />
        </div>
        <TextField
          label="Animation Theme"
          value={form().animationTheme}
          onChange={(animationTheme) => set({ animationTheme })}
          placeholder="slow tide"
        />
        <div class="space-y-1.5">
          <span class="label">Pinned Person</span>
          <Select
            label="Pinned Person"
            value={form().person}
            onChange={(person) => set({ person })}
            options={[NONE, ...(people.data ?? []).map((p) => p.name)]}
          />
        </div>
        <ProjectLimits
          value={form().constraints}
          favourites={form().loras}
          onChange={(constraints) => set({ constraints })}
          onFavourites={(loras) => set({ loras })}
        />
        <SwitchRow
          label="Higher Priority"
          hint="Dream gives this project more turns."
          checked={form().favoured}
          onChange={(favoured) => set({ favoured })}
        />
      </div>
    </Sheet>
  );
}
