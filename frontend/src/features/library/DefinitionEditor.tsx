import {
  Alert,
  Button,
  FocusTrap,
  NumberInput,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Tabs,
  Text,
  TextInput,
} from "@mantine/core";
import { useForm } from "@mantine/form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";

import { sharedProfileFields } from "../../../../shared/profiles";
import { titleCase } from "../../../../shared/titles";
import { api, post } from "../../api";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { LoadingState } from "../../ui/LoadingState";
import { AiFlag, NameWithFlags } from "../../ui/NameWithFlags";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { SettingGroup } from "../../ui/SettingRows";
import { TextBox } from "../../ui/TextBox";
import { usePhone } from "../../ui/usePhone";
import { useReturnFocus } from "../../ui/useReturnFocus";
import { workspaceModal } from "../../ui/workspaceModal";
import { modelsQuery } from "../generation/GenerationProvider";
import { loraInfoQuery } from "../generation/LoraPicker";
import { backendLabel } from "../generation/payload";
import { catalogueQuery, definitionsKey } from "./queries";
import { VersionTitle } from "./Versions";
import { WorkflowConnections } from "./WorkflowConnections";

export type DefinitionKind = "profile" | "guide";
interface DefinitionMeta {
  version: number;
  aiDrafted?: boolean;
  origin?: string;
  by?: string;
  editedAt?: string;
}
export interface LoadedDefinition {
  warnings?: string[];
  text?: string;
  pack?: Record<string, unknown>;
  hash: string;
  version?: DefinitionMeta;
  meta?: DefinitionMeta;
}
interface Check {
  ok: boolean;
  errors: string[];
  warnings: string[];
}
export const definitionPath = (kind: DefinitionKind, id: string) =>
  `/api/profiles/${kind === "profile" ? "editable" : "guides"}/${encodeURIComponent(id)}`;
const pretty = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
/** A saved version's text as the editor holds it. */
export async function definitionVersionText(kind: DefinitionKind, id: string, number: number) {
  const { version } = await api<{ version: { text?: string; pack?: Record<string, unknown> } }>(
    `${definitionPath(kind, id)}/versions/${number}`,
  );
  return version.text || pretty(version.pack);
}
/** A lowercase, hyphenated ID from a name, as the backend takes one. */
const idFromName = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function DefinitionForm({
  kind,
  id,
  loaded,
  restored,
  creating,
  existingIds,
  close,
}: {
  kind: DefinitionKind;
  id: string;
  loaded: LoadedDefinition;
  restored?: string;
  creating: boolean;
  existingIds: string[];
  close: () => void;
}) {
  const client = useQueryClient();
  const form = useForm({
    initialValues: { id, text: loaded.text || pretty(loaded.pack || { name: "", summary: "" }) },
  });
  const [tab, setTab] = useState<string | null>("details");
  const [idEdited, setIdEdited] = useState(false);
  const [check, setCheck] = useState<Check | null>(null);
  // A restored version opens as an unsaved change over the current one.
  useEffect(() => {
    if (restored) form.setFieldValue("text", restored);
  }, []);
  const path = definitionPath(kind, form.values.id);
  let raw: Record<string, unknown> | undefined,
    error = "";
  try {
    const parsed = JSON.parse(form.values.text);
    if (!object(parsed)) throw new Error("A definition must be a JSON object.");
    raw = parsed;
  } catch (cause) {
    error = (cause as Error).message;
  }
  const block = kind === "profile" ? (raw && object(raw.studio) ? raw.studio : undefined) : raw;
  // A combined profile: the structured fields show and edit the backend it runs on, over the shared ones.
  const backends = kind === "profile" && object(block?.backends) ? block.backends : undefined;
  const backendIds = Object.keys(backends || {});
  const backend = backends
    ? backendIds.includes(String(block!.backend))
      ? String(block!.backend)
      : backendIds[0]
    : "";
  const backendBlock = backends && object(backends[backend]) ? backends[backend] : undefined;
  const metadata = block && backendBlock ? { ...block, ...backendBlock } : block;
  const metadataRaw = backendBlock ? { graph: backendBlock.graph, studio: metadata } : raw;
  function setId(id: string) {
    form.setFieldValue("id", id);
    if (kind === "profile") field("id", id);
  }
  function field(name: string, value: unknown) {
    if (!raw || !block) return;
    const next =
      backendBlock && name !== "backend" && !sharedProfileFields.includes(name)
        ? { ...block, backends: { ...backends, [backend]: { ...backendBlock, [name]: value } } }
        : { ...block, [name]: value };
    form.setFieldValue("text", pretty(kind === "profile" ? { ...raw, studio: next } : next));
    setCheck(null);
  }
  function nested(name: string, key: string, value: unknown) {
    field(name, { ...(object(metadata?.[name]) ? metadata[name] : {}), [key]: value });
  }
  const refresh = () => {
    void client.invalidateQueries({ queryKey: definitionsKey });
    void client.invalidateQueries({ queryKey: modelsQuery.queryKey });
    void client.invalidateQueries({ queryKey: catalogueQuery.queryKey });
    void client.invalidateQueries({ queryKey: loraInfoQuery.queryKey });
    void client.invalidateQueries({ queryKey: ["definition", kind, id] });
    void client.invalidateQueries({ queryKey: ["definition-versions", kind, id] });
  };
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: async () => {
      if (error) throw new Error(error);
      if (!form.values.id.trim()) throw new Error("Choose a definition ID.");
      if (creating && existingIds.includes(form.values.id))
        throw new Error("That ID already exists. Edit the existing definition or choose a new ID.");
      // The whole block, so a duplicated combined profile keeps every backend.
      if (creating && kind === "profile")
        return post("/api/workflows/import", { workflow: raw, metadata: block });
      return api(path, {
        method: "PUT",
        body: JSON.stringify(
          kind === "profile"
            ? { text: form.values.text, baseHash: loaded.hash }
            : { pack: raw, baseHash: loaded.hash },
        ),
      });
    },
    onSuccess: () => {
      refresh();
      close();
    },
  });
  const validate = useMutation({
    meta: { inlineError: true },
    mutationFn: () => post<{ check: Check }>(`${path}/check`, { text: form.values.text }),
    onSuccess: ({ check }) => setCheck(check),
  });
  const action = useMutation({
    meta: { inlineError: true },
    mutationFn: (action: "approve") => post(`${path}/${action}`, { baseHash: loaded.hash }),
    onSuccess: () => {
      refresh();
      close();
    },
  });
  const meta = loaded.version || loaded.meta;
  const noun = kind === "profile" ? "Model" : "Guide";
  const busy = save.isPending || action.isPending;
  const collision = creating && existingIds.includes(form.values.id);
  return (
    // The fields scroll above a pinned footer when the dialog has a fixed height (a roomy guide).
    <Stack
      component="form"
      gap="md"
      flex={1}
      mih={0}
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <Stack gap="md" flex={1} mih={0} style={{ overflowY: "auto" }}>
        {loaded.warnings?.length ? (
          <Alert color="yellow" title="Workflow Import Review">
            {loaded.warnings.map((message, index) => (
              <Text key={index} size="sm">
                {message}
              </Text>
            ))}
          </Alert>
        ) : null}
        {save.error && <Alert color="red">{save.error.message}</Alert>}
        {action.error && <Alert color="red">{action.error.message}</Alert>}
        {error && <Alert color="red">{error} Repair the definition in Advanced JSON.</Alert>}
        <Tabs value={tab} onChange={setTab} keepMounted={false}>
          <Tabs.List>
            <Tabs.Tab value="details">Details</Tabs.Tab>
            {kind === "profile" && <Tabs.Tab value="connections">Connections</Tabs.Tab>}
            <Tabs.Tab value="advanced">Advanced JSON</Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="details" pt="md">
            <Stack gap="md">
              {!metadata ? (
                <Alert color="yellow">
                  Repair this file's model metadata in Advanced JSON to edit it here.
                </Alert>
              ) : (
                <>
                  <TextInput
                    label="Name"
                    required
                    value={String(metadata.name || "")}
                    onChange={(event) => {
                      field("name", event.currentTarget.value);
                      if (creating && !idEdited && kind !== "profile")
                        setId(idFromName(event.currentTarget.value));
                    }}
                  />
                  <TextInput
                    label="Definition ID"
                    description={
                      creating ? "Follows the name until edited; fixed once created." : undefined
                    }
                    value={form.values.id}
                    readOnly={!creating}
                    required
                    error={collision ? "This ID already exists." : undefined}
                    onChange={(event) => {
                      setIdEdited(true);
                      setId(event.currentTarget.value);
                    }}
                  />
                  {kind === "profile" ? (
                    <>
                      {backends && (
                        <Select
                          label="Backend"
                          description="Where this model runs. Details and Connections edit this backend; Advanced JSON holds every backend."
                          data={backendIds.map((id) => ({ value: id, label: backendLabel(id) }))}
                          value={backend}
                          allowDeselect={false}
                          onChange={(value) => value && field("backend", value)}
                        />
                      )}
                      <SimpleGrid cols={{ base: 1, sm: 2 }}>
                        <TextInput
                          label="Family ID"
                          value={String(metadata.family || "")}
                          onChange={(event) => field("family", event.currentTarget.value)}
                        />
                        <Select
                          label="Output"
                          data={[
                            { value: "image", label: "Image" },
                            { value: "video", label: "Video" },
                          ]}
                          value={String(metadata.kind || "image")}
                          allowDeselect={false}
                          onChange={(value) => field("kind", value)}
                        />
                      </SimpleGrid>
                      <Switch
                        label="Uncensored"
                        checked={metadata.uncensored === true}
                        onChange={(event) => field("uncensored", event.currentTarget.checked)}
                      />
                      <TextBox
                        label="Description"
                        autosize
                        minRows={2}
                        value={String(metadata.description || "")}
                        onChange={(value) => field("description", value)}
                      />
                      <SimpleGrid cols={{ base: 1, sm: 2 }}>
                        <TextInput
                          label="Model & Fine-Tune Label"
                          value={String(
                            (metadata.recipe as Record<string, unknown>)?.modelLabel || "",
                          )}
                          onChange={(event) =>
                            nested("recipe", "modelLabel", event.currentTarget.value)
                          }
                        />
                        <TextInput
                          label="Workflow Preset Label"
                          value={String((metadata.recipe as Record<string, unknown>)?.label || "")}
                          onChange={(event) => nested("recipe", "label", event.currentTarget.value)}
                        />
                      </SimpleGrid>
                      <TextInput
                        label="Conditioning"
                        description="The model's declared workflow conditioning."
                        value={String(
                          (metadata.recipe as Record<string, unknown>)?.conditioning || "",
                        )}
                        onChange={(event) =>
                          nested("recipe", "conditioning", event.currentTarget.value)
                        }
                      />
                      <SettingGroup title="Generation Defaults">
                        <SimpleGrid cols={{ base: 1, sm: 2 }}>
                          {[
                            "width",
                            "height",
                            "steps",
                            "cfg",
                            "denoise",
                            "count",
                            "frames",
                            "fps",
                            "duration",
                          ].map((key) => (
                            <NumberInput
                              key={key}
                              label={
                                key === "cfg" ? "Guidance" : key === "fps" ? "FPS" : titleCase(key)
                              }
                              value={
                                typeof (metadata.defaults as Record<string, unknown>)?.[key] ===
                                "number"
                                  ? (metadata.defaults as Record<string, number>)[key]
                                  : ""
                              }
                              onChange={(value) =>
                                nested("defaults", key, value === "" ? undefined : value)
                              }
                            />
                          ))}
                        </SimpleGrid>
                      </SettingGroup>
                    </>
                  ) : (
                    <>
                      <TextBox
                        label="Summary"
                        autosize
                        minRows={3}
                        value={String(metadata.summary || "")}
                        onChange={(value) => field("summary", value)}
                      />
                      {Object.entries(metadata)
                        .filter(
                          ([key, value]) =>
                            !["name", "summary", "rules"].includes(key) &&
                            (typeof value === "string" ||
                              (Array.isArray(value) &&
                                value.length &&
                                value.every((item) => typeof item === "string"))),
                        )
                        .map(([key, value]) => (
                          <TextBox
                            key={key}
                            label={key.replaceAll("_", " ")}
                            description={Array.isArray(value) ? "One entry per line." : undefined}
                            autosize
                            minRows={2}
                            value={Array.isArray(value) ? value.join("\n") : String(value)}
                            onChange={(text) =>
                              field(key, Array.isArray(value) ? text.split("\n") : text)
                            }
                          />
                        ))}
                      {(!Object.hasOwn(metadata, "rules") ||
                        (Array.isArray(metadata.rules) &&
                          metadata.rules.every((rule) => typeof rule === "string"))) && (
                        <TextBox
                          label="Rules"
                          description="One rule per line."
                          autosize
                          minRows={3}
                          value={Array.isArray(metadata.rules) ? metadata.rules.join("\n") : ""}
                          onChange={(value) => field("rules", value.split("\n"))}
                        />
                      )}
                    </>
                  )}
                </>
              )}
            </Stack>
          </Tabs.Panel>
          {kind === "profile" && (
            <Tabs.Panel value="connections" pt="md">
              {raw && metadata ? (
                <WorkflowConnections
                  id={form.values.id}
                  backend={backend}
                  raw={metadataRaw!}
                  metadata={metadata}
                  onChange={field}
                />
              ) : (
                <Alert color="yellow">
                  Repair the model metadata in Advanced JSON before editing connections.
                </Alert>
              )}
            </Tabs.Panel>
          )}
          <Tabs.Panel value="advanced" pt="md">
            <Stack gap="sm">
              <Text size="sm" c="dimmed">
                For workflow graphs, control mappings and nested guide variants. The other tabs keep
                everything else.
              </Text>
              <TextBox
                label={`${noun} JSON`}
                autosize
                minRows={14}
                maxRows={28}
                spellCheck={false}
                value={form.values.text}
                styles={{ input: { fontFamily: "monospace" } }}
                onChange={(text) => {
                  form.setFieldValue("text", text);
                  setCheck(null);
                }}
              />
            </Stack>
          </Tabs.Panel>
        </Tabs>
        {validate.error && <Alert color="red">{validate.error.message}</Alert>}
        {check && (
          <Alert
            color={check.ok ? "green" : "red"}
            title={check.ok ? "Model Check Passed" : "Model Needs Changes"}
          >
            {[...check.errors, ...check.warnings].map((message) => (
              <Text key={message} size="sm">
                {message}
              </Text>
            ))}
          </Alert>
        )}
      </Stack>
      <DialogFooter
        onCancel={close}
        secondary={[
          ...(kind === "profile" && !creating
            ? [
                {
                  label: "Check",
                  loading: validate.isPending,
                  disabled: !!error,
                  onClick: () => validate.mutate(),
                },
              ]
            : []),
          ...(meta?.aiDrafted
            ? [
                {
                  label: "Approve",
                  disabled: busy || form.isDirty(),
                  onClick: () => action.mutate("approve"),
                },
              ]
            : []),
        ]}
      >
        <Button
          type="submit"
          disabled={
            !!error || collision || busy || (!creating && !form.isDirty()) || save.isPending
          }
        >
          {creating ? "Create" : "Save"}
        </Button>
      </DialogFooter>
    </Stack>
  );
}
export function DefinitionEditor({
  kind,
  id,
  close,
  creating,
  restored,
  existingIds = [],
}: {
  kind: DefinitionKind;
  id: string;
  close: () => void;
  creating?: LoadedDefinition;
  /** A saved version's text to open as an unsaved change (Versions › Restore…). */
  restored?: string;
  existingIds?: string[];
}) {
  const dialog = useId();
  const phone = usePhone();
  useReturnFocus();
  const loaded = useQuery({
    queryKey: ["definition", kind, id],
    queryFn: () => api<LoadedDefinition>(definitionPath(kind, id)),
    enabled: !creating,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const data = creating || loaded.data;
  const client = useQueryClient();
  // A list opened before the definition was removed still shows it; refresh it so the row goes.
  useEffect(() => {
    if (loaded.error) void client.invalidateQueries({ queryKey: definitionsKey });
  }, [loaded.error, client]);
  const title = `${creating ? "New" : "Edit"} ${kind === "profile" ? "Model" : "Guide"}`;
  const meta = data?.version || data?.meta;
  // A guide's many text fields take the Library's room on desktop, its footer pinned below them.
  const roomy = kind === "guide" && !phone;
  return (
    <PhoneModal
      id={dialog}
      opened
      onClose={closeWhenTop(dialog, close)}
      title={
        creating ? (
          title
        ) : (
          <NameWithFlags
            name={<VersionTitle title={title} version={meta?.version} />}
            flags={meta?.aiDrafted && <AiFlag />}
          />
        )
      }
      size={roomy ? workspaceModal.size : undefined}
      styles={
        roomy
          ? {
              content: { height: workspaceModal.height, display: "flex", flexDirection: "column" },
              body: { flex: 1, minHeight: 0, display: "flex", flexDirection: "column" },
            }
          : undefined
      }
      closeButtonProps={{ "aria-label": "Close Definition Editor" }}
    >
      <FocusTrap.InitialFocus />
      {!data ? (
        loaded.error ? (
          <Stack>
            <Alert color="red">
              {loaded.error.message} It may have just been removed; the list now shows what is
              saved.
            </Alert>
            <DialogFooter>
              <Button onClick={close}>Close</Button>
            </DialogFooter>
          </Stack>
        ) : (
          <LoadingState label="Loading Definition" />
        )
      ) : (
        <DefinitionForm
          key={data.hash}
          kind={kind}
          id={id}
          loaded={data}
          restored={restored}
          creating={!!creating}
          existingIds={existingIds}
          close={close}
        />
      )}
    </PhoneModal>
  );
}
