import { Alert, Button, Stack, TextInput } from "@mantine/core";
import { useState } from "react";

import { ClearButton } from "../../ui/ClearButton";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { ProjectAnimation } from "./ProjectAnimation";
import { ProjectBriefField } from "./ProjectBriefField";
import { type DreamProjectInput, blankProject, briefFields, maxName } from "./ProjectFields";
import { ProjectLimits } from "./ProjectLimits";
import { ProjectPerson } from "./ProjectPerson";

/**
 * A project's name, brief, pinned person, animation and limits, from `initial`; its primary action
 * (`action`: Create, Save or Accept) hands the edited input to `onSubmit`.
 */
export function ProjectForm({
  initial,
  action,
  pending,
  error,
  onSubmit,
  onClose,
}: {
  initial: DreamProjectInput;
  action: string;
  pending: boolean;
  error?: string;
  onSubmit: (input: DreamProjectInput) => void;
  onClose?: () => void;
}) {
  const [draft, setDraft] = useState<DreamProjectInput>(() => structuredClone(initial));
  const change = (patch: Partial<DreamProjectInput>) =>
    setDraft((previous) => ({ ...previous, ...patch }));
  const name = (
    <TextInput
      label="Name"
      required
      maxLength={maxName}
      data-autofocus
      value={draft.name}
      onChange={(event) => change({ name: event.currentTarget.value })}
    />
  );
  const fields = briefFields.map(([key, label, description, max]) => (
    <ProjectBriefField
      key={key}
      field={key}
      name={draft.name}
      brief={draft.brief.description}
      label={label}
      description={description}
      autosize
      maxLength={max}
      value={draft.brief[key] ?? ""}
      onChange={(value) =>
        setDraft((previous) => ({ ...previous, brief: { ...previous.brief, [key]: value } }))
      }
    />
  ));
  const rest = (
    <>
      <ProjectAnimation
        theme={draft.animationTheme}
        onChange={(animationTheme) => change({ animationTheme })}
      />
      <ProjectPerson person={draft.person} onChange={(person) => change({ person })} />
      <ProjectLimits
        constraints={draft.constraints}
        favourites={draft.brief.loras}
        onChange={(constraints) => change({ constraints })}
        onFavourites={(loras) => change({ brief: { ...draft.brief, loras } })}
      />
      {error && <Alert color="red">{error}</Alert>}
    </>
  );
  const footer = (
    <DialogFooter pending={pending} onCancel={onClose}>
      <ClearButton
        disabled={pending}
        onClear={() =>
          setDraft({
            ...draft,
            animationTheme: undefined,
            brief: { ...blankProject.brief },
            constraints: {},
            person: undefined,
          })
        }
      />
      <Button
        type="submit"
        loading={pending}
        disabled={!draft.name.trim() || !draft.brief.description.trim()}
      >
        {action}
      </Button>
    </DialogFooter>
  );
  return (
    <Stack
      component="form"
      flex={1}
      mih={0}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit({ ...draft, name: draft.name.trim() });
      }}
    >
      {name}
      {fields}
      {rest}
      {footer}
    </Stack>
  );
}
