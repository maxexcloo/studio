import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Input,
  Menu,
  Modal,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  TextInput,
} from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";

import { maxMenuBrief } from "../../../../shared/suggestions";
import { api, post } from "../../api";
import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { DataTable, TableRecord } from "../../ui/DataTable";
import { icons } from "../../ui/icons";
import {
  FilterChoices,
  SectionHeader,
  SectionToolbar,
  ToolbarAction,
} from "../../ui/SectionToolbar";
import { TextBox } from "../../ui/TextBox";
import { usePhone } from "../../ui/usePhone";
import { useReturnFocus } from "../../ui/useReturnFocus";
import { assistantQuery } from "../generation/PromptAssistant";
import { type PromptStyle, type PromptStyleList, promptStylesQuery } from "./queries";
import { VersionsDialog } from "./Versions";

const path = "/api/profiles/prompt-styles";
const audiences = [
  { value: "everyone", label: "Everyone" },
  { value: "uncensored", label: "Uncensored Only" },
];

/** Saves the whole list over the hash it was read at, then refreshes the list and the menus. */
function useSaveStyles() {
  const client = useQueryClient();
  const refresh = () => {
    void client.invalidateQueries({ queryKey: promptStylesQuery.queryKey });
    void client.invalidateQueries({ queryKey: assistantQuery.queryKey });
  };
  // The saved list's answer becomes the cache at once, so the next edit is over its new hash.
  const save = async (styles: PromptStyle[], baseHash: string) => {
    const saved = await api<PromptStyleList>(path, {
      method: "PUT",
      body: JSON.stringify({ styles, baseHash }),
    });
    client.setQueryData(promptStylesQuery.queryKey, saved);
    return saved;
  };
  return { save, refresh };
}

/** A new style's ID from its name, kept apart from the IDs already used. */
function newId(label: string, taken: string[]) {
  const base =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "style";
  let id = base === "custom" ? "custom-style" : base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

type Kind = PromptStyle["kind"];
const menuKinds = {
  animate: "Animate",
  change: "Edit & Recreate",
  improve: "Improve Prompt",
} satisfies Record<Kind, string>;
const menus = [
  { value: "animate", label: "Animate" },
  { value: "edit", label: "Edit" },
  { value: "improve", label: "Improve Prompt" },
  { value: "recreate", label: "Recreate" },
];

function usedIn(style: PromptStyle): readonly string[] {
  return style.kind === "change" ? (style.actions ?? ["edit", "recreate"]) : [style.kind];
}

const usedInLabel = (style: PromptStyle) =>
  menus
    .filter(({ value }) => usedIn(style).includes(value))
    .map(({ label }) => label)
    .join(" & ");

/** A style's ID is unique within its menu; a refetch replaces the objects an open dialog holds. */
const same = (a: PromptStyle, b: PromptStyle) => a.id === b.id && a.kind === b.kind;

function StyleEditor({
  style,
  menu,
  list: { styles, hash },
  close,
}: {
  style: PromptStyle | null;
  menu: string | null;
  list: PromptStyleList;
  close: () => void;
}) {
  const phone = usePhone();
  useReturnFocus();
  const { save, refresh } = useSaveStyles();
  const action = menu === "edit" || menu === "recreate" ? menu : undefined;
  const [draft, setDraft] = useState<PromptStyle>(
    style || {
      id: "",
      kind: action ? "change" : menu === "animate" ? "animate" : "improve",
      actions: action ? [action] : undefined,
      label: "",
      description: "",
      instruction: "",
      enabled: true,
    },
  );
  const change = (patch: Partial<PromptStyle>) => setDraft((current) => ({ ...current, ...patch }));
  const mutation = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      save(
        style
          ? styles.map((entry) => (same(entry, style) ? draft : entry))
          : [
              ...styles,
              {
                ...draft,
                id: newId(
                  draft.label,
                  styles.filter((entry) => entry.kind === draft.kind).map((entry) => entry.id),
                ),
              },
            ],
        hash,
      ),
    onSuccess: close,
    onSettled: refresh,
  });
  const canSave =
    !mutation.isPending &&
    draft.label.trim() &&
    draft.description.trim() &&
    draft.instruction.trim();
  return (
    <Modal
      opened
      onClose={close}
      title={style ? "Edit Template" : "New Template"}
      fullScreen={phone}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (canSave) mutation.mutate();
        }}
      >
        <Stack>
          {mutation.error && <Alert color="red">{mutation.error.message}</Alert>}
          {!style && (
            <Input.Wrapper label="Template Type">
              <SegmentedControl
                aria-label="Template Type"
                fullWidth
                data={Object.entries(menuKinds).map(([value, label]) => ({ value, label }))}
                value={draft.kind}
                onChange={(kind) =>
                  change({
                    kind: kind as Kind,
                    actions: kind === "change" && action ? [action] : undefined,
                    modifier: undefined,
                  })
                }
              />
            </Input.Wrapper>
          )}
          {draft.kind === "change" && (
            <Input.Wrapper label="Show In">
              <SegmentedControl
                aria-label="Show In"
                fullWidth
                data={[
                  { value: "both", label: "Edit & Recreate" },
                  { value: "edit", label: "Edit" },
                  { value: "recreate", label: "Recreate" },
                ]}
                value={draft.actions?.length === 1 ? draft.actions[0]! : "both"}
                onChange={(value) =>
                  change({
                    actions: value === "edit" || value === "recreate" ? [value] : undefined,
                  })
                }
              />
            </Input.Wrapper>
          )}
          {draft.kind === "animate" && (
            <Checkbox
              label="Modifier"
              description="Applies alongside the chosen theme."
              checked={Boolean(draft.modifier)}
              onChange={(event) => change({ modifier: event.currentTarget.checked || undefined })}
            />
          )}
          <TextInput
            label="Name"
            required
            data-autofocus
            value={draft.label}
            onChange={(event) => change({ label: event.currentTarget.value })}
          />
          <TextInput
            label="Brief"
            description="One short line under its name in the menu, about 40 characters."
            required
            maxLength={maxMenuBrief}
            value={draft.description}
            onChange={(event) => change({ description: event.currentTarget.value })}
          />
          <TextBox
            label="Instruction"
            description="What the assistant writes to: the style, theme or change it applies."
            required
            autosize
            minRows={4}
            maxRows={14}
            inline
            value={draft.instruction}
            onChange={(instruction) => change({ instruction })}
          />
          <Input.Wrapper
            label="Offered To"
            description="Uncensored Only styles may write explicit prompts and are offered only to accounts with Uncensored Models."
          >
            <SegmentedControl
              aria-label="Offered To"
              fullWidth
              data={audiences}
              value={draft.uncensored ? "uncensored" : "everyone"}
              onChange={(value) => change({ uncensored: value === "uncensored" || undefined })}
            />
          </Input.Wrapper>
          <DialogFooter pending={mutation.isPending} onCancel={close}>
            <Button type="submit" disabled={!canSave}>
              {style ? "Save" : "Create"}
            </Button>
          </DialogFooter>
        </Stack>
      </form>
    </Modal>
  );
}

export function PromptTemplates({ heading }: { heading: ReactNode }) {
  const client = useQueryClient();
  const list = useQuery(promptStylesQuery);
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState<string | null>(null);
  const [versionsFrom, setVersionsFrom] = useState<string>();
  const [restoring, setRestoring] = useState<{ version: number; baseHash: string }>();
  const [editing, setEditing] = useState<{ style: PromptStyle | null; list: PromptStyleList }>();
  const [deleting, setDeleting] = useState<{ style: PromptStyle; list: PromptStyleList }>();
  const { save, refresh } = useSaveStyles();
  const styles = list.data?.styles || [];
  const phone = usePhone();
  const includedMenus = menus.filter(({ value }) =>
    styles.some((style) => usedIn(style).includes(value)),
  );
  const menuFilter =
    includedMenus.length > 1 && includedMenus.some(({ value }) => value === menu) ? menu : null;
  const visibleStyles = styles.filter((style) => !menuFilter || usedIn(style).includes(menuFilter));
  // Switches apply at once, showing the change before the save answers.
  const apply = useMutation({
    mutationFn: ({ styles: next, hash }: PromptStyleList) => save(next, hash),
    onMutate: async (next) => {
      await client.cancelQueries({ queryKey: promptStylesQuery.queryKey });
      const previous = client.getQueryData(promptStylesQuery.queryKey);
      client.setQueryData(promptStylesQuery.queryKey, next);
      return previous;
    },
    onError: (_error, _next, previous) => {
      client.setQueryData(promptStylesQuery.queryKey, previous);
    },
    onSettled: refresh,
  });
  const remove = useMutation({
    meta: { inlineError: true },
    mutationFn: ({ style, list }: NonNullable<typeof deleting>) =>
      save(
        list.styles.filter((entry) => !same(entry, style)),
        list.hash,
      ),
    onSuccess: () => setDeleting(undefined),
    onSettled: refresh,
  });
  const approve = useMutation({
    mutationFn: (baseHash: string) => post(`${path}/approve`, { baseHash }),
    onSettled: refresh,
  });
  const restore = useMutation({
    meta: { inlineError: true },
    mutationFn: (choice: NonNullable<typeof restoring>) =>
      post<PromptStyleList>(`${path}/revert`, choice),
    onSuccess: (saved) => {
      client.setQueryData(promptStylesQuery.queryKey, saved);
      refresh();
      setRestoring(undefined);
    },
  });
  const edit = (style: PromptStyle | null) => {
    if (list.data && !apply.isPending) setEditing({ style, list: list.data });
  };
  return (
    <Stack gap="md">
      <SectionHeader heading={heading}>
        <SectionToolbar
          label="Templates"
          query={query}
          onQueryChange={setQuery}
          filters={
            includedMenus.length > 1 && (
              <FilterChoices
                label="Used In"
                data={includedMenus}
                value={menuFilter}
                onChange={setMenu}
              />
            )
          }
          filterCount={Number(Boolean(menuFilter))}
          onClearFilters={() => setMenu(null)}
          actions={
            <>
              <Button
                variant="default"
                disabled={!list.data?.meta?.version}
                onClick={() => setVersionsFrom(list.data?.hash)}
              >
                Versions…
              </Button>
              <ToolbarAction
                label="New Template"
                icon={icons.add}
                disabled={!list.data || apply.isPending}
                onClick={() => edit(null)}
              />
            </>
          }
        />
      </SectionHeader>
      {list.data?.meta?.aiDrafted && (
        <Alert color="orange" title="AI Draft">
          <Stack gap="xs" align="start">
            <Text size="sm">These templates were drafted in chat. Review them, then approve.</Text>
            <Button
              size="compact-sm"
              disabled={approve.isPending || apply.isPending}
              onClick={() => list.data && approve.mutate(list.data.hash)}
            >
              Approve
            </Button>
          </Stack>
        </Alert>
      )}
      {list.error ? (
        <Alert color="red">{list.error.message}</Alert>
      ) : (
        <DataTable
          label="Templates"
          rows={visibleStyles}
          rowKey={(style) => `${style.kind}:${style.id}`}
          rowName={(style) => style.label}
          loading={list.isPending && "Loading Templates"}
          query={query}
          searchText={(style) => [
            style.label,
            style.description,
            style.instruction,
            usedInLabel(style),
          ]}
          empty="No Templates"
          initialSort={{ key: "name", descending: false }}
          columns={[
            {
              key: "enabled",
              header: "Enabled",
              sortValue: (style) => Number(!style.enabled),
              width: 96,
              cell: (style) => (
                <Switch
                  aria-label={`Enable ${style.label}`}
                  // Phones fold the switch under the name, away from its column's heading.
                  label={phone ? "Enabled" : undefined}
                  checked={style.enabled}
                  disabled={apply.isPending}
                  onChange={(event) => {
                    if (!list.data) return;
                    const enabled = event.currentTarget.checked;
                    apply.mutate({
                      ...list.data,
                      styles: styles.map((entry) =>
                        entry === style ? { ...entry, enabled } : entry,
                      ),
                    });
                  }}
                />
              ),
            },
            {
              key: "name",
              header: "Name",
              sortValue: (style) => style.label,
              main: true,
              cell: (style) => (
                <TableRecord
                  name={style.label}
                  flags={
                    <>
                      {style.modifier && <Badge size="sm">Modifier</Badge>}
                      {style.uncensored && (
                        <Badge
                          size="sm"
                          color="orange"
                          leftSection={<icons.uncensored size={12} />}
                        >
                          Uncensored
                        </Badge>
                      )}
                    </>
                  }
                  detail={style.description}
                  openLabel={`Edit ${style.label}`}
                  onOpen={() => edit(style)}
                />
              ),
            },
            {
              key: "menu",
              header: "Used In",
              sortValue: usedInLabel,
              cell: (style) => (
                <Text size={phone ? "xs" : "sm"} c={phone ? "dimmed" : undefined}>
                  {usedInLabel(style)}
                </Text>
              ),
            },
          ]}
          rowActions={(style) => (
            <>
              <Menu.Item leftSection={<icons.edit size={16} />} onClick={() => edit(style)}>
                Edit
              </Menu.Item>
              <Menu.Divider />
              <Menu.Item
                color="red"
                leftSection={<icons.delete size={16} />}
                disabled={apply.isPending}
                onClick={() => {
                  if (!list.data) return;
                  remove.reset();
                  setDeleting({ style, list: list.data });
                }}
              >
                Delete
              </Menu.Item>
            </>
          )}
        />
      )}
      {editing && (
        <StyleEditor
          style={editing.style}
          menu={menuFilter}
          list={editing.list}
          close={() => setEditing(undefined)}
        />
      )}
      {versionsFrom && (
        <VersionsDialog
          name="Templates"
          path={`${path}/versions`}
          current={list.data?.meta?.version}
          load={async (version) => version}
          onRestore={(version) => {
            restore.reset();
            setRestoring({ version, baseHash: versionsFrom });
          }}
          close={() => setVersionsFrom(undefined)}
        />
      )}
      <ConfirmDialog
        opened={Boolean(restoring)}
        title="Restore Template Version"
        action="Restore"
        pending={restore.isPending}
        error={restore.error?.message}
        onConfirm={() => restoring && restore.mutate(restoring)}
        onClose={() => setRestoring(undefined)}
      >
        Replace the active templates with version {restoring?.version}?
      </ConfirmDialog>
      <ConfirmDialog
        opened={!!deleting}
        title="Delete Template"
        action="Delete"
        pending={remove.isPending}
        error={remove.error?.message}
        onConfirm={() => deleting && remove.mutate(deleting)}
        onClose={() => setDeleting(undefined)}
      >
        {`Delete ${deleting?.style.label}?`}
      </ConfirmDialog>
    </Stack>
  );
}
