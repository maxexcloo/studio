import { createMemo, createSignal, Show } from "solid-js";

import type { PluginAppSetting } from "../../api/types.gen";
import { firstReady } from "../../data/models";
import { useSaveWorkDefaults } from "../../queries/admin";
import { noop, reportError } from "../../queries/client";
import { useModels } from "../../queries/models";
import {
  hasPlugin,
  useAppSettings,
  useDeployment,
  useMe,
  useRenameMe,
  useSaveSetting,
  useStudioDefaults,
} from "../../queries/settings";
import { useApplySettings } from "../../queries/setup";
import { Button } from "../../ui/button";
import { Group } from "../../ui/group";
import { Locked, Row } from "../../ui/row";
import { Select } from "../../ui/select";
import { TextField } from "../../ui/text-field";
import { NothingYet } from "../gallery/nothing-yet";
import { useSettingChoices } from "../settings/sections/config-choices";
import { DefaultRows } from "../settings/sections/default-rows";
import { Placed } from "../settings/sections/plugins";
import { confirmRestart, movesTo } from "../shell/restart";
import { Step, type StepProps } from "./step";

const SIGN_IN: Record<string, [name: string, hint: string]> = {
  "single-user": [
    "Single-User",
    "One person on this computer with no sign-in screen. Ideal for local desktop use.",
  ],
  local: [
    "Studio Passwords",
    "Username and password accounts managed inside Studio in Administration › Users.",
  ],
  oidc: [
    "Single Sign-On",
    "External OpenID Connect provider. People join automatically when they first sign in.",
  ],
};

const SIGN_IN_OPTIONS = [
  { value: "single-user", label: "Single-User", description: "One person, no password." },
  { value: "local", label: "Studio Passwords", description: "Usernames & passwords." },
  { value: "oidc", label: "Single Sign-On", description: "OpenID Connect provider." },
];

const lockReason = (s?: PluginAppSetting) => {
  if (!s) return undefined;
  if (s.source === "env") return `Set by ${s.envVar}`;
  if (s.source === "file" && !s.writable) return "Set in read-only studio.yaml";
  return undefined;
};

/** Inline text editor inside a setup row: shows text + Edit, expands to input + Save/Cancel. */
function EditableRow(props: {
  label: string;
  hint?: string;
  value: string;
  placeholder?: string;
  locked?: string;
  pending?: boolean;
  error?: string;
  onSave: (next: string) => Promise<void>;
}) {
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const [err, setErr] = createSignal("");
  const open = () => {
    setDraft(props.value);
    setErr("");
    setEditing(true);
  };
  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    setErr("");
    try {
      await props.onSave(draft().trim());
      setEditing(false);
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Could not save.");
    }
  };
  return (
    <Locked why={props.locked}>
      <Row label={props.label} hint={props.hint} stack>
        <Show
          when={editing()}
          fallback={
            <>
              <span class="max-w-64 truncate text-sm text-muted">{props.value || "None"}</span>
              <Show when={!props.locked}>
                <Button size="sm" variant="secondary" onClick={open}>
                  Edit
                </Button>
              </Show>
            </>
          }
        >
          <form class="flex w-full max-w-sm items-start gap-2" onSubmit={(e) => void submit(e)}>
            <div class="min-w-0 flex-1">
              <TextField
                label={props.label}
                hideLabel
                autofocus
                placeholder={props.placeholder}
                value={draft()}
                onChange={setDraft}
                error={err() || props.error}
              />
            </div>
            <Button
              type="submit"
              pending={props.pending}
              disabled={!draft().trim() && !props.placeholder}
            >
              Save
            </Button>
            <Button
              type="button"
              variant="tertiary"
              disabled={props.pending}
              onClick={() => setEditing(false)}
            >
              Cancel
            </Button>
          </form>
        </Show>
      </Row>
    </Locked>
  );
}

/** Who is setting Studio up, and how people reach and sign in to it. */
export function AccountStep(props: StepProps) {
  const me = useMe();
  const deployment = useDeployment();
  const settings = useAppSettings();
  const rename = useRenameMe();
  const save = useSaveSetting();

  const find = (key: string): PluginAppSetting | undefined =>
    settings.data?.find((s) => s.key === key);
  const canEdit = (key: string) => {
    const s = find(key);
    return !!s && !lockReason(s);
  };
  const lockedNote = (key: string) => {
    const s = find(key);
    return s?.source === "env" ? `Set by ${s.envVar}.` : "Configured in studio.yaml.";
  };
  const stringVal = (key: string, fallback = "") => {
    const v = find(key)?.value;
    return typeof v === "string" && v ? v : fallback;
  };
  const mode = () => stringVal("auth.mode", deployment.data?.signIn ?? "single-user");
  const signIn = () => SIGN_IN[mode()] ?? SIGN_IN["single-user"]!;
  const publicUrl = () => stringVal("server.public-url", deployment.data?.publicUrl ?? "");
  const restartPending = () =>
    [
      "server.public-url",
      "auth.mode",
      "auth.issuer",
      "auth.client-id",
      "auth.client-secret-env",
      "auth.admin-group",
    ].some((k) => find(k)?.restart);

  const saveName = async (name: string) => {
    if (!name || name === me.data?.name) return;
    await rename.mutate(name);
  };
  const saveSetting = async (key: string, value: string) => {
    await save.mutate({ key, value: value || null });
  };

  return (
    <Step
      title="Your Account"
      hint="You administer this Studio. Adjust how people reach and sign in to it — every setting can change later in Administration."
      direction={props.direction}
      action="Continue"
      onAction={props.next}
    >
      <Group title="Administrator">
        {/* Someone who signs in with a password is shown by their username. */}
        <Show
          when={!me.data?.password}
          fallback={
            <Row label="Username" hint="You sign in with it. Change it later in Settings.">
              <span class="text-sm text-muted">{me.data?.name}</span>
            </Row>
          }
        >
          <EditableRow
            label="Display Name"
            hint="Shown across Studio and in shared work. Change it later from Administration › Upkeep › Set Up Studio."
            value={me.data?.name ?? ""}
            pending={rename.isPending}
            onSave={saveName}
          />
        </Show>
        <Row label="Access" hint="Full access to Studio's settings, models, plugins and accounts.">
          <span class="text-sm text-muted">Administrator</span>
        </Row>
      </Group>

      <Group title="Access & Sign-In">
        <Locked why={lockReason(find("auth.mode"))}>
          <Row
            label="Sign-In"
            hint={
              canEdit("auth.mode")
                ? `${signIn()[1]}${find("auth.mode")?.restart ? " Applies once Studio restarts." : ""}`
                : `${signIn()[1]} ${lockedNote("auth.mode")}`
            }
            stack
          >
            <Show
              when={canEdit("auth.mode")}
              fallback={<span class="text-sm text-muted">{signIn()[0]}</span>}
            >
              <Select
                hideLabel
                label="Sign-In"
                value={mode()}
                options={SIGN_IN_OPTIONS}
                onChange={(v) => void saveSetting("auth.mode", v).catch(noop)}
              />
            </Show>
          </Row>
        </Locked>

        <EditableRow
          label="Public Address"
          hint={
            canEdit("server.public-url")
              ? `Origin browsers${hasPlugin(me, "mcp") ? " and MCP clients" : ""} use to reach Studio.${find("server.public-url")?.restart ? " Applies once Studio restarts." : ""}`
              : `Origin browsers${hasPlugin(me, "mcp") ? " and MCP clients" : ""} use. ${lockedNote("server.public-url")}`
          }
          value={publicUrl()}
          placeholder="https://studio.example.org"
          locked={lockReason(find("server.public-url"))}
          pending={save.isPending}
          onSave={(v) => saveSetting("server.public-url", v)}
        />
      </Group>

      <Show when={mode() === "oidc" && !!find("auth.issuer")}>
        <Group title="Single Sign-On">
          <EditableRow
            label="Issuer"
            hint="Your OpenID Connect provider URL."
            value={stringVal("auth.issuer")}
            placeholder="https://login.example.org"
            locked={lockReason(find("auth.issuer"))}
            pending={save.isPending}
            onSave={(v) => saveSetting("auth.issuer", v)}
          />
          <EditableRow
            label="Client ID"
            hint="Studio's OIDC client identifier."
            value={stringVal("auth.client-id")}
            placeholder="studio"
            locked={lockReason(find("auth.client-id"))}
            pending={save.isPending}
            onSave={(v) => saveSetting("auth.client-id", v)}
          />
          <EditableRow
            label="Client Secret Variable"
            hint="Environment variable holding the OIDC client secret."
            value={stringVal("auth.client-secret-env")}
            placeholder="STUDIO_AUTH_CLIENT_SECRET"
            locked={lockReason(find("auth.client-secret-env"))}
            pending={save.isPending}
            onSave={(v) => saveSetting("auth.client-secret-env", v)}
          />
          <EditableRow
            label="Admin Group"
            hint="OIDC group whose members become administrators on sign-in."
            value={stringVal("auth.admin-group")}
            placeholder="administrators"
            locked={lockReason(find("auth.admin-group"))}
            pending={save.isPending}
            onSave={(v) => saveSetting("auth.admin-group", v)}
          />
        </Group>
      </Show>

      <Show when={restartPending()}>
        <p class="text-xs text-muted">
          Sign-in and address changes are saved and will take effect when Studio restarts at the end
          of setup.
        </p>
      </Show>
    </Step>
  );
}

/** The settings a new Studio leaves unset though Radiance may serve a model for them. */
const PICKED = ["models.embedding", "models.vision"];

/** What new work and Studio itself use, of the models Radiance serves; a new Studio starts with one picked for each. */
export function ModelsStep(props: StepProps) {
  const me = useMe();
  const models = useModels();
  const work = useStudioDefaults();
  const saveWork = useSaveWorkDefaults();
  const settings = useAppSettings();
  const save = useSaveSetting();
  const choices = useSettingChoices(() => settings.data ?? []);
  // One picked for each left unset, shown at once and saved with Continue.
  const [changed, setChanged] = createSignal<Record<string, string | null>>({});
  const held = createMemo(() =>
    Object.fromEntries(
      PICKED.flatMap((key) => {
        if (!me.data?.setup || !settings.data?.some((s) => s.key === key && !s.source)) return [];
        const value =
          key in changed() ? changed()[key] : firstReady(choices().models.get(key) ?? [])?.id;
        return value === undefined ? [] : [[key, value]];
      }),
    ),
  );
  const next = async () => {
    // One at a time, as each answers with the whole list.
    for (const [key, value] of Object.entries(held())) if (value) await save.mutate({ key, value });
    props.next();
  };
  return (
    <Step
      title="Choose Models"
      hint="Pick what new creations start with and which optional helper models Studio uses behind the scenes."
      direction={props.direction}
      back={props.back}
      action="Continue"
      pending={save.isPending}
      onAction={() => void next().catch(noop)}
    >
      <Show when={models.isSuccess && models.data?.length} fallback={<NothingYet label="Models" />}>
        <Show when={work.data}>
          {(w) => (
            <Group title="New Work" note="Composer & Chat defaults">
              <DefaultRows
                modelsOnly
                value={w()}
                onChange={(patch) => saveWork.mutate({ ...w(), ...patch })}
              />
            </Group>
          )}
        </Show>
        <div class="space-y-2">
          <p class="px-1 text-xs text-muted">
            Optional helpers unlock prompt rewriting{hasPlugin(me, "chat") ? " and Chat" : ""}{" "}
            (Writing), automatic titles, tags{hasPlugin(me, "dream") ? " and Dream reviews" : ""}{" "}
            (Vision), and Similar search{hasPlugin(me, "taste") ? " and Taste" : ""} (Embedding).
          </p>
          <Placed
            section="assistant"
            groupOf={() => "Assistant"}
            held={{
              values: held(),
              set: (key, value) => setChanged((c) => ({ ...c, [key]: value })),
            }}
          />
        </div>
      </Show>
    </Step>
  );
}

/** Which plugins run, as Administration › Plugins shows them; going on restarts Studio where one changed. */
export function PluginsStep(props: StepProps) {
  const settings = useAppSettings();
  const apply = useApplySettings();
  const waiting = () => !!settings.data?.some((s) => s.restart);
  const hasAgentSettings = () => !!settings.data?.some((s) => s.key.startsWith("agent."));
  const restart = async () => {
    await apply.mutate();
    props.next();
    // The pages and events of the plugins that now run load with the page.
    setTimeout(() => location.reload());
  };
  const next = () => {
    if (!waiting()) return props.next();
    const go = () => void restart().catch(reportError);
    if (movesTo(settings.data)) confirmRestart(settings.data, go);
    else go();
  };
  return (
    <Step
      title="Choose Plugins"
      hint="Core plugins like Chat, Compare, Dream and Taste work out of the box. Enable optional integrations such as Cloud (OpenAI-compatible or Grok gateways), Civitai, Reddit or MCP — changes apply when Studio restarts."
      direction={props.direction}
      back={props.back}
      action={waiting() ? "Restart & Continue" : "Continue"}
      pending={apply.isPending}
      onAction={next}
      onSkip={waiting() ? props.next : undefined}
    >
      <Placed section="plugins" />
      <Show when={hasAgentSettings()}>
        <Group title="Studio Agent" note="Optional" collapsible defaultOpen={false}>
          <p class="py-2 text-xs text-muted">
            Studio Agent manages Radiance's model and LoRA files. Point it at local folders on this
            computer (Model Directory &amp; LoRA Directory) or a remote Studio Agent URL in Docker
            or Kubernetes.
          </p>
          <Placed
            section="connections"
            groupOf={(key) => (key.startsWith("agent.") ? "" : "__skip__")}
            own={{ __skip__: () => null }}
          />
        </Group>
      </Show>
    </Step>
  );
}
