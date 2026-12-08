import { Alert, Button, Stack, TextInput } from "@mantine/core";
import { Fragment, useLayoutEffect, useRef, useState } from "react";

import { ClearButton } from "../../ui/ClearButton";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { keepFocus } from "../../ui/keepFocus";
import { TextToolsBar } from "../../ui/TextBox";
import type { SheetTyping } from "../../ui/TextEntrySheet";
import { ProjectAnimation } from "./ProjectAnimation";
import { ProjectBriefField } from "./ProjectBriefField";
import { type DreamProjectInput, blankProject, briefFields, maxName } from "./ProjectFields";
import { ProjectLimits } from "./ProjectLimits";
import { ProjectPerson } from "./ProjectPerson";

import classes from "./ProjectForm.module.css";

/**
 * A project's name, brief, pinned person, animation and limits, from `initial`; its primary action
 * (`action`: Create, Save or Accept) hands the edited input to `onSubmit`. On phones (`typing`) a
 * text box being typed in fills the sheet with a Done bar, and the form's scroll comes back after.
 */
export function ProjectForm({
  initial,
  action,
  pending,
  typing,
  error,
  onSubmit,
  onClose,
}: {
  initial: DreamProjectInput;
  action: string;
  pending: boolean;
  typing?: SheetTyping;
  error?: string;
  onSubmit: (input: DreamProjectInput) => void;
  onClose?: () => void;
}) {
  const [draft, setDraft] = useState<DreamProjectInput>(() => structuredClone(initial));
  const [toolsBar, setToolsBar] = useState<HTMLDivElement | null>(null);
  const fieldsRef = useRef<HTMLDivElement>(null);
  const scrollTop = useRef(0);
  const field = typing?.field;
  useLayoutEffect(() => {
    if (!field && fieldsRef.current) fieldsRef.current.scrollTop = scrollTop.current;
  }, [field]);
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
  const fields = briefFields.map(([key, label, description, max]) => {
    const box = (
      <ProjectBriefField
        key={key}
        field={key}
        name={draft.name}
        brief={draft.brief.description}
        label={label}
        description={field ? undefined : description}
        autosize={field !== key}
        inline={Boolean(typing)}
        maxLength={max}
        value={draft.brief[key] ?? ""}
        onChange={(value) =>
          setDraft((previous) => ({ ...previous, brief: { ...previous.brief, [key]: value } }))
        }
      />
    );
    return typing ? (
      <div key={key} data-text-box={key} hidden={Boolean(field && field !== key)}>
        {box}
      </div>
    ) : (
      box
    );
  });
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
        if (field) typing?.done();
        else onSubmit({ ...draft, name: draft.name.trim() });
      }}
    >
      {typing ? (
        <>
          <Stack
            ref={fieldsRef}
            className={classes.fields}
            data-typing-field={field}
            onScroll={(event) => {
              if (!field) scrollTop.current = event.currentTarget.scrollTop;
            }}
          >
            <div data-text-box="name" hidden={Boolean(field && field !== "name")}>
              {name}
            </div>
            <TextToolsBar.Provider value={toolsBar}>{fields}</TextToolsBar.Provider>
            {!field && rest}
          </Stack>
          <div className={classes.footer}>
            {/* Keyed apart, so the click that ends typing can't land on Create as it replaces Done. */}
            {field ? (
              <DialogFooter key="typing">
                <div className={classes.tools} ref={setToolsBar} />
                <Button onMouseDown={keepFocus} onClick={typing.done}>
                  Done
                </Button>
              </DialogFooter>
            ) : (
              <Fragment key="form">{footer}</Fragment>
            )}
          </div>
        </>
      ) : (
        <>
          {name}
          {fields}
          {rest}
          {footer}
        </>
      )}
    </Stack>
  );
}
