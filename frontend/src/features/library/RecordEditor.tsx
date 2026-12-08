import { Alert, Button, FocusTrap, Stack, Switch, Tabs, Text, TextInput } from "@mantine/core";
import { type ComponentType, useId, useState } from "react";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { AiFlag, NameWithFlags } from "../../ui/NameWithFlags";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { TextBox } from "../../ui/TextBox";
import { usePhone } from "../../ui/usePhone";
import { useReturnFocus } from "../../ui/useReturnFocus";
import { workspaceModal } from "../../ui/workspaceModal";
import { useAccess } from "../generation/composer/access";
import {
  type Data,
  type LibraryEntry,
  type LibraryProposal,
  autoId,
  dataOf,
  idFromName,
  stable,
  useDecideDraft,
  useSaveEntry,
} from "./entries";
import { DataJson } from "./fields";
import { VersionTitle } from "./Versions";

export type FieldsProps = { data: Data; onChange: (data: Data) => void; id: string };

/** How one kind's records read and edit. */
export interface KindSpec {
  kind: string;
  /** One record, as in New Guide and Delete Guide. */
  noun: string;
  /** The form over the record's data; Advanced JSON edits the rest. */
  Fields?: ComponentType<FieldsProps>;
  /** A new record's data. */
  initial?: Data;
  /** What the ID names when it isn't read from the name, such as a Radiance model. */
  idLabel?: string;
  /** The description's label; false leaves it out. */
  description?: string | false;
  /** Takes the Library's room on desktop, for long instructions. */
  roomy?: boolean;
  /** IDs nobody reads, made from the name when created, so the form leaves them out. */
  autoId?: boolean;
  /** Tools under the name, such as Suggest Name. */
  NameTools?: ComponentType<{ data: Data; name: string; onName: (name: string) => void }>;
}

/** The editor that is open: a saved record, a new one, or either opened on a draft or a version. */
export interface Editing {
  /** The record as saved; version 0 for a new one. */
  entry: LibraryEntry;
  /** What the form opens on as an unsaved change: a restored version or a draft. */
  start?: Pick<LibraryEntry, "data" | "description" | "name" | "uncensored">;
  draft?: LibraryProposal;
  /** The saved version it opens on, by Versions › Restore…. */
  restored?: number;
}

type Form = Pick<LibraryEntry, "description" | "id" | "name" | "uncensored"> & { data: Data };

const formOf = (entry: Pick<LibraryEntry, "data" | "description" | "name" | "uncensored">) => ({
  data: dataOf(entry),
  description: entry.description,
  name: entry.name,
  uncensored: entry.uncensored,
});

/** A Library record's editor: name, ID, description and its kind's form, with Advanced JSON. */
export function RecordEditor({
  editing,
  spec,
  existingIds,
  canEdit,
  close,
}: {
  editing: Editing;
  spec: KindSpec;
  existingIds: string[];
  canEdit: boolean;
  close: () => void;
}) {
  const dialog = useId();
  const phone = usePhone();
  useReturnFocus();
  const { admin, uncensored } = useAccess();
  const { entry, draft, restored } = editing;
  const creating = entry.version === 0;
  const [form, setForm] = useState<Form>({ ...formOf(editing.start ?? entry), id: entry.id });
  const [idEdited, setIdEdited] = useState(Boolean(entry.id || spec.idLabel));
  const [jsonError, setJsonError] = useState(false);
  const [tab, setTab] = useState<string | null>("details");
  const save = useSaveEntry();
  const decide = useDecideDraft();
  const set = (patch: Partial<Form>) => setForm((previous) => ({ ...previous, ...patch }));
  const dirty = creating || stable(formOf(entry)) !== stable(formOf({ ...entry, ...form }));
  const asDraft = draft && stable(formOf(draft.entry)) === stable(formOf({ ...entry, ...form }));
  const collision = creating && form.id !== entry.id && existingIds.includes(form.id);
  const busy = save.isPending || decide.isPending;
  const roomy = spec.roomy && !phone;
  const submit = () =>
    save.mutate(
      {
        ...entry,
        ...form,
        id: creating && spec.autoId ? autoId(form.name) : form.id.trim(),
        name: form.name.trim(),
      },
      {
        // An edited draft is saved in its place, so the draft itself is declined.
        onSuccess: () =>
          draft
            ? decide.mutate({ decision: "decline", proposal: draft }, { onSuccess: close })
            : close(),
      },
    );
  const title = `${creating ? "New" : canEdit ? "Edit" : ""} ${spec.noun}`.trim();
  return (
    <PhoneModal
      id={dialog}
      opened
      onClose={closeWhenTop(dialog, close)}
      returnFocus={false}
      title={
        creating ? (
          <NameWithFlags name={title} flags={draft && <AiFlag />} />
        ) : (
          <NameWithFlags
            name={<VersionTitle title={title} version={entry.version} />}
            flags={draft && <AiFlag />}
          />
        )
      }
      size={roomy ? workspaceModal.size : "lg"}
      styles={
        roomy
          ? {
              content: { height: workspaceModal.height, display: "flex", flexDirection: "column" },
              body: { flex: 1, minHeight: 0, display: "flex", flexDirection: "column" },
            }
          : undefined
      }
      closeButtonProps={{ "aria-label": `Close ${title}` }}
    >
      <FocusTrap.InitialFocus />
      <Stack
        component="form"
        gap="md"
        flex={1}
        mih={0}
        onSubmit={(event) => {
          event.preventDefault();
          if (canEdit && dirty && !busy && !collision && !jsonError && form.name.trim()) submit();
        }}
      >
        <Stack gap="md" flex={1} mih={0} style={{ overflowY: "auto" }}>
          {draft && (
            <Alert color="orange" title="Draft">
              {creating
                ? "A proposed new record. Approve adds it as it was proposed."
                : "A proposed change, shown here unsaved. Approve saves it as it was proposed."}
            </Alert>
          )}
          {restored !== undefined && (
            <Text size="sm" c="dimmed">
              Opened on v{restored}. Save to make it the current version.
            </Text>
          )}
          {(save.error || decide.error) && (
            <Alert color="red">{(save.error || decide.error)?.message}</Alert>
          )}
          <Tabs value={tab} onChange={setTab} keepMounted={false}>
            <Tabs.List>
              <Tabs.Tab value="details">Details</Tabs.Tab>
              <Tabs.Tab value="advanced">Advanced JSON</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="details" pt="md">
              <fieldset disabled={!canEdit} style={{ all: "unset", display: "contents" }}>
                <Stack gap="md">
                  <TextInput
                    label="Name"
                    required
                    data-autofocus={creating || undefined}
                    value={form.name}
                    onChange={(event) => {
                      const name = event.currentTarget.value;
                      set(creating && !idEdited ? { id: idFromName(name), name } : { name });
                    }}
                  />
                  {spec.NameTools && (
                    <spec.NameTools
                      data={form.data}
                      name={form.name}
                      onName={(name) => set({ name })}
                    />
                  )}
                  {!spec.autoId && (
                    <TextInput
                      label={spec.idLabel ?? "ID"}
                      description={
                        creating && !spec.idLabel
                          ? "Follows the name until edited; fixed once created."
                          : undefined
                      }
                      value={form.id}
                      readOnly={!creating}
                      required
                      error={collision ? "This ID already exists." : undefined}
                      onChange={(event) => {
                        setIdEdited(true);
                        set({ id: event.currentTarget.value });
                      }}
                    />
                  )}
                  {spec.description !== false && (
                    <TextBox
                      label={spec.description ?? "Description"}
                      autosize
                      minRows={2}
                      value={form.description}
                      onChange={(description) => set({ description })}
                    />
                  )}
                  {admin && uncensored && (
                    <Switch
                      label="Uncensored"
                      description="Shown only to accounts allowed uncensored models."
                      checked={form.uncensored}
                      onChange={(event) => set({ uncensored: event.currentTarget.checked })}
                    />
                  )}
                  {spec.Fields && (
                    <spec.Fields id={form.id} data={form.data} onChange={(data) => set({ data })} />
                  )}
                </Stack>
              </fieldset>
            </Tabs.Panel>
            <Tabs.Panel value="advanced" pt="md">
              <DataJson
                data={form.data}
                readOnly={!canEdit}
                onChange={(data) => set({ data })}
                onValid={(valid) => setJsonError(!valid)}
              />
            </Tabs.Panel>
          </Tabs>
        </Stack>
        {canEdit ? (
          <DialogFooter
            pending={busy}
            onCancel={close}
            secondary={
              draft
                ? [
                    {
                      label: "Decline",
                      disabled: busy,
                      onClick: () =>
                        decide.mutate(
                          { decision: "decline", proposal: draft },
                          { onSuccess: close },
                        ),
                    },
                    {
                      label: "Approve",
                      disabled: busy || !asDraft,
                      onClick: () =>
                        decide.mutate(
                          { decision: "accept", proposal: draft },
                          { onSuccess: close },
                        ),
                    },
                  ]
                : []
            }
          >
            <Button
              type="submit"
              disabled={
                !dirty ||
                busy ||
                collision ||
                jsonError ||
                !form.name.trim() ||
                !(spec.autoId || form.id.trim())
              }
            >
              {creating ? "Create" : "Save"}
            </Button>
          </DialogFooter>
        ) : (
          <DialogFooter>
            <Button onClick={close}>Close</Button>
          </DialogFooter>
        )}
      </Stack>
    </PhoneModal>
  );
}
