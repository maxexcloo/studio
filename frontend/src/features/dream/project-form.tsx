import { useMutation } from "@tanstack/solid-query";
import { createSignal, Show } from "solid-js";

import type { DreamConstraints, DreamProject } from "../../api/types.gen";
import { saveProject } from "../../queries/dream-projects";
import { Button } from "../../ui/button";
import { ErrorMessage } from "../../ui/error-message";
import { DialogFooter } from "../../ui/modal";
import { Sheet } from "../../ui/sheet";
import { SwitchRow } from "../../ui/switch";
import { TextField } from "../../ui/text-field";
import { BriefField } from "./brief-field";
import { ProjectLimits } from "./project-limits";

type Form = {
  name: string;
  description: string;
  styles: string;
  avoid: string;
  animationTheme: string;
  favoured: boolean;
  constraints: DreamConstraints;
  loras: string[];
};
const blank: Form = {
  name: "",
  description: "",
  styles: "",
  avoid: "",
  animationTheme: "",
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
        favoured: p.favoured,
        constraints: p.constraints,
        loras: p.brief.loras ?? [],
      }
    : blank;

/** New Project and Edit Project. Brief and styles are text for generation models, so American English. */
export function ProjectForm(props: { project?: DreamProject | "new"; onClose: () => void }) {
  const existing = () => (props.project === "new" ? undefined : props.project);
  const [form, setForm] = createSignal<Form>(() => formOf(existing()));
  // The form stays open with its edits when a save is refused, as when the project changed meanwhile.
  const save = useMutation(() => ({
    mutationFn: saveProject,
    meta: { inlineError: true },
    onSuccess: () => props.onClose(),
  }));
  const close = () => {
    save.reset();
    props.onClose();
  };
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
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
        brief: {
          description: f.description,
          styles: f.styles,
          avoid: f.avoid,
          loras: f.loras,
        },
        constraints: f.constraints,
        localTaste: p?.localTaste,
        version: p?.version,
      },
    });
  };
  return (
    <Sheet
      open={!!props.project}
      onOpenChange={(open) => !open && close()}
      title={existing() ? "Edit Project" : "New Project"}
      placement="right"
      tall
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={!form().name.trim() || !form().description.trim() || save.isPending}
            onClick={submit}
          >
            {existing() ? "Save" : "Create"}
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
        <BriefField
          field="description"
          label="Brief"
          name={form().name}
          brief={form().description}
          value={form().description}
          onChange={(description) => set({ description })}
          rows={3}
          placeholder="What Dream should explore"
        />
        <BriefField
          field="styles"
          label="Styles"
          name={form().name}
          brief={form().description}
          value={form().styles}
          onChange={(styles) => set({ styles })}
          rows={2}
          placeholder="soft haze, muted film tones"
        />
        <BriefField
          field="avoid"
          label="Avoid"
          name={form().name}
          brief={form().description}
          value={form().avoid}
          onChange={(avoid) => set({ avoid })}
          rows={2}
          placeholder="people, text"
        />
        <TextField
          label="Animate Template"
          value={form().animationTheme}
          onChange={(animationTheme) => set({ animationTheme })}
          placeholder="slow tide"
        />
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
        <Show when={save.error}>{(err) => <ErrorMessage>{err().message}</ErrorMessage>}</Show>
      </div>
    </Sheet>
  );
}
