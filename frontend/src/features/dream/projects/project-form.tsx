import { useNavigate } from "@solidjs/router";
import { useMutation } from "@tanstack/solid-query";
import { ChevronDown } from "lucide";
import { createEffect, createSignal, For, Show } from "solid-js";

import type {
  DreamCast,
  DreamConstraints,
  DreamProject,
  DreamProjectInput,
  DreamProjectInputInput,
  DreamProposal,
  LibraryTemplate,
} from "../../../api/types.gen";
import { looseTemplates, templateFolders } from "../../../app/library/template-menu";
import type { Written } from "../../../app/openers/new-project";
import { reportError } from "../../../queries/client/client";
import { useTemplates } from "../../../queries/library/library";
import { useWrites } from "../../../queries/plugins/projects";
import { Button } from "../../../ui/buttons/button";
import { Select } from "../../../ui/fields/select";
import { TextField } from "../../../ui/fields/text-field";
import { WrittenArea } from "../../../ui/fields/written-area";
import { DialogFooter } from "../../../ui/layers/modal";
import { Sheet } from "../../../ui/layers/sheet";
import { ErrorMessage } from "../../../ui/marks/error-message";
import { Icon } from "../../../ui/marks/icon";
import { toast } from "../../../ui/notices/toast";
import { Group, Reveal } from "../../../ui/rows/group";
import { nameProject, saveProject, writeBrief } from "../queries/projects";
import { ProjectCast } from "./project-cast";
import { ProjectLimits } from "./project-limits";
import { acceptLabel } from "./proposal-diff";

type Form = {
  name: string;
  description: string;
  styles: string;
  avoid: string;
  animationTheme: string;
  cast: DreamCast;
  constraints: DreamConstraints;
  loras: string[];
};
const blank: Form = {
  name: "",
  description: "",
  styles: "",
  avoid: "",
  animationTheme: "",
  cast: {},
  constraints: {},
  loras: [],
};
const formOf = (p?: DreamProject | DreamProjectInput): Form =>
  p
    ? {
        name: p.name,
        description: p.brief.description,
        styles: p.brief.styles ?? "",
        avoid: p.brief.avoid ?? "",
        animationTheme: p.animationTheme ?? "",
        cast: p.cast ?? {},
        constraints: p.constraints,
        loras: p.brief.loras ?? [],
      }
    : blank;

/** Whether anything under More Options is set. */
const optioned = (f: Form) =>
  !!(f.styles || f.avoid || f.animationTheme || f.loras.length) ||
  [...Object.values(f.cast), ...Object.values(f.constraints)].some((v) =>
    Array.isArray(v) ? v.length : v,
  );

function useAnimateOffered(saved: () => string = () => "") {
  const templates = useTemplates("animate", () => [saved()]);
  return () => (templates.data ?? []).filter((t) => !t.modifier);
}
/** The template a project saved, by its ID or, as older ones were, by its instruction. */
const named = <T extends { id: string; instruction?: string }>(offered: T[], saved: string) =>
  offered.find((t) => t.id === saved || t.instruction === saved);
/** A template's name, with its folder's on Pick for Me, as every folder has one. */
const titled = (t: LibraryTemplate) => (t.pick ? `${t.name} (${t.group})` : t.name);
/** What a saved template no longer offered reads as. */
const gone = (saved: string) => (saved.startsWith("animate:") ? "Unavailable" : saved);

/**
 * The Library's Animate templates as a project's choices, after Automatic, by ID. A saved one stored
 * by its instruction reads as its template, and one no longer offered stays as the current choice.
 */
export function useAnimateChoices(saved: () => string) {
  const offered = useAnimateOffered(saved);
  const value = () => named(offered(), saved())?.id ?? saved();
  // After Automatic, each folder's templates under its heading, then those in none.
  const options = () => [
    { value: "", label: "Automatic" },
    ...(offered().some((t) => t.id === value()) || !value()
      ? []
      : [{ value: value(), label: gone(value()) }]),
    ...templateFolders(offered()).flatMap(({ label, list }) =>
      list.map((t, i) => ({ value: t.id, label: titled(t), section: i ? undefined : label })),
    ),
    ...looseTemplates(offered()).map((t, i) => ({
      value: t.id,
      label: t.name,
      section: i ? undefined : "Other",
    })),
  ];
  return {
    value,
    options,
    label: () => options().find((o) => o.value === value())?.label,
  };
}

/** Names a saved Animate template as the project's own row does. */
export function useAnimateName() {
  const offered = useAnimateOffered();
  return (saved: string) => {
    const t = named(offered(), saved);
    return t ? titled(t) : gone(saved);
  };
}

/**
 * New Project, blank or from a draft, and Edit Project, or with `accept` a suggestion's draft to
 * edit before accepting it. A new one asks only what to explore, as Studio names it; the rest is
 * under More Options.
 * Brief and styles are text for generation models, so American English.
 */
export function ProjectForm(props: {
  project?: DreamProject | DreamProjectInput;
  accept?: (draft: DreamProjectInputInput) => void;
  /** The suggestion `accept` answers. */
  suggestion?: DreamProposal;
  /** Writes a new project's brief as the form opens. */
  write?: () => Promise<Written>;
  onClose: () => void;
  onCreated?: (p: DreamProject) => void;
}) {
  const id = () => (props.project as DreamProject | undefined)?.id;
  const [form, setForm] = createSignal<Form>(() => formOf(props.project));
  const [more, setMore] = createSignal(() => optioned(formOf(props.project)));
  const writes = useWrites();
  const [writing, setWriting] = createSignal(false);
  createEffect(
    () => (props.project ? props.write : undefined),
    (write) => {
      if (!write) return;
      let current = true;
      setWriting(true);
      write()
        .then(({ description, name = "", styles = "", loras = [] }) => {
          // What was typed meanwhile stays.
          if (current && !form().description.trim())
            set({ description, name: form().name || name, styles, loras });
        })
        .catch(reportError)
        .finally(() => current && setWriting(false));
      return () => {
        current = false;
        setWriting(false);
      };
    },
  );
  const blankNew = () => !id() && !props.accept;
  // Studio names a new project, so its name is asked for only where it can't or its name was refused.
  const naming = () => blankNew() && writes();
  const named = () => !naming() || !!save.error;
  const animate = useAnimateChoices(() => form().animationTheme);
  // The form stays open with its edits when a save is refused, as when the project changed meanwhile.
  const navigate = useNavigate();
  // The save whose failure this form shows, until it closes.
  let asking: Parameters<typeof saveProject>[0] | undefined;
  const save = useMutation(() => ({
    mutationFn: async (sent: Parameters<typeof saveProject>[0]) => {
      const { name, brief } = sent.input;
      if (name) return saveProject(sent);
      const written = await nameProject(brief.description);
      set({ name: written });
      return saveProject({ ...sent, input: { ...sent.input, name: written } });
    },
    meta: { inlineError: true },
    onError: (e: Error, sent) => {
      if (asking !== sent)
        toast.error(`${sent.input.name || "The new project"} wasn't saved. ${e.message}`);
    },
    onSuccess: (saved) => {
      if (!id()) props.onCreated?.(saved);
      props.onClose();
      // A new project says which one is already close, to open instead; it never blocks.
      const near = "close" in saved ? saved.close : undefined;
      if (near)
        toast(`Close to “${near.name}”`, {
          duration: 8000,
          action: near.archived
            ? undefined
            : {
                label: "Open",
                onClick: () => navigate(`/dream-settings/projects?project=${near.id}`),
              },
        });
    },
  }));
  const close = () => {
    asking = undefined;
    save.reset();
    props.onClose();
  };
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const submit = () => {
    const f = form(),
      p = props.project;
    const input = {
      name: f.name.trim(),
      enabled: p?.enabled ?? true,
      favoured: p?.favoured,
      animationTheme: f.animationTheme || undefined,
      cast: f.cast,
      brief: {
        description: f.description,
        styles: f.styles,
        avoid: f.avoid,
        loras: f.loras,
      },
      constraints: f.constraints,
      localTaste: p?.localTaste,
      tryOff: p?.tryOff,
      version: p?.version,
    };
    if (props.accept) {
      props.accept(input);
      props.onClose();
    } else save.mutate((asking = { id: id(), input }));
  };
  const name = () => (
    <TextField
      label="Name"
      value={form().name}
      onChange={(name) => set({ name })}
      placeholder={named() ? "Coastal Light" : "Written for You"}
    />
  );
  const title = () => (props.accept ? "Edit Suggestion" : id() ? "Edit Project" : "New Project");
  return (
    <Sheet
      open={!!props.project}
      onOpenChange={(open) => !open && close()}
      title={title()}
      placement="right"
      tall
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={
              (named() && !form().name.trim()) || !form().description.trim() || save.isPending
            }
            onClick={submit}
          >
            {props.accept ? acceptLabel(props.suggestion) : id() ? "Save" : "Create"}
          </Button>
        </DialogFooter>
      }
    >
      <div class="space-y-4">
        <Show when={props.suggestion}>{(p) => <About proposal={p()} />}</Show>
        <Show when={!blankNew() && named()}>{name()}</Show>
        <BriefField
          field="description"
          label={blankNew() ? "What Should Dream Explore?" : "Brief"}
          name={form().name}
          brief={form().description}
          value={form().description}
          onChange={(description) => set({ description })}
          pending={writing()}
          rows={3}
          placeholder="Quiet harbours at first light"
        />
        <Show when={blankNew() && named()}>{name()}</Show>
        <Button
          variant="ghost"
          size="sm"
          class="-ml-2"
          aria-expanded={more() ? "true" : "false"}
          onClick={() => setMore((m) => !m)}
        >
          More Options
          <Icon of={ChevronDown} class={["transition-transform", !more() && "-rotate-90"]} />
        </Button>
        <Reveal when={more()} class="-mx-1 px-1">
          <div class="space-y-4">
            <Show when={!named()}>{name()}</Show>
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
            <Select
              label="Animate Template"
              value={animate.value()}
              onChange={(animationTheme) => set({ animationTheme })}
              options={animate.options()}
            />
            <ProjectCast value={form().cast} onChange={(cast) => set({ cast })} />
            <Group title="Generation Limits">
              <div class="py-3">
                <ProjectLimits
                  value={form().constraints}
                  favourites={form().loras}
                  onChange={(constraints) => set({ constraints })}
                  onFavourites={(loras) => set({ loras })}
                />
              </div>
            </Group>
          </div>
        </Reveal>
        <Show when={save.error}>{(err) => <ErrorMessage>{err().message}</ErrorMessage>}</Show>
      </div>
    </Sheet>
  );
}

/** One text of a project's brief, which Studio writes from the project's name and Brief. */
function BriefField(props: {
  field: "description" | "styles" | "avoid";
  label: string;
  name: string;
  brief: string;
  value: string;
  onChange: (value: string) => void;
  rows: number;
  placeholder: string;
  /** Being written from elsewhere. */
  pending?: boolean;
}) {
  const writes = useWrites();
  const write = async () => {
    const sent = { name: props.name, brief: props.brief, value: props.value };
    const text = await writeBrief(props.field, sent);
    return props.name === sent.name ? text : undefined;
  };
  return (
    <WrittenArea
      label={props.label}
      value={props.value}
      onChange={props.onChange}
      rows={props.rows}
      placeholder={props.placeholder}
      write={writes() ? write : undefined}
      pending={props.pending}
      disabled={!(props.name.trim() || props.brief.trim() || props.value.trim())}
    />
  );
}

/** What a suggested brief fixes and leaves open, with pictures it holds. */
export function About(props: { proposal: DreamProposal }) {
  return (
    <>
      <Show when={props.proposal.scope}>
        <p class="text-sm wrap-break-word">{props.proposal.scope}</p>
      </Show>
      <Show when={props.proposal.examples?.length}>
        <ul class="list-disc space-y-0.5 pl-5 text-sm wrap-break-word">
          <For each={props.proposal.examples}>{(e) => <li>{e}</li>}</For>
        </ul>
      </Show>
    </>
  );
}
