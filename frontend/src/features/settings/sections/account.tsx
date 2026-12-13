import { createSignal, For, Show } from "solid-js";

import { useModels } from "../../../queries/models";
import {
  changePassword,
  hasPlugin,
  isAdmin,
  useMe,
  usePreferences,
  useSavePreferences,
  useSetUncensored,
  useSignInInfo,
} from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { DialogFooter, Modal } from "../../../ui/modal";
import { Select } from "../../../ui/select";
import { SwitchRow } from "../../../ui/switch";
import { TextField } from "../../../ui/text-field";
import { LEVELS, useEnhance } from "../../composer/enhance";
import { Group, Row } from "../form";
import { COUNTS, LENGTHS, ModelSelect, withStudioDefault } from "./defaults";

const MODELS = {
  imageModel: { label: "Image", kind: "image", edit: false, hint: undefined },
  editModel: { label: "Edit", kind: "image", edit: true, hint: "Edit, Recreate and masks use it." },
  videoModel: { label: "Video", kind: "video", edit: false, hint: undefined },
  textModel: {
    label: "Text",
    kind: "chat",
    edit: false,
    hint: "Chats, prompt writing and captions.",
  },
} as const;
type ModelKey = keyof typeof MODELS;

/** Account: what Studio offers this person, and who is signed in. */
export default function Account() {
  const me = useMe();
  const preferences = usePreferences();
  const signIn = useSignInInfo();
  const save = useSavePreferences();
  const enhance = useEnhance();
  const uncensored = useSetUncensored();
  const models = useModels();
  const of = (kind: string, edit = false) =>
    (models.data ?? []).filter(
      (m) => m.capabilities.kind === kind && (!edit || m.capabilities.edit),
    );
  const [changing, setChanging] = createSignal(false);
  const admin = () => isAdmin(me);
  return (
    <>
      <Group title="Content">
        <SwitchRow
          label="Keep Recent Prompts"
          hint="Offer your recent prompts in the composer."
          checked={preferences.data?.promptHistory ?? true}
          onChange={(promptHistory) => save.mutate({ promptHistory })}
        />
        <Show when={hasPlugin(me, "chat") && me.data?.access.features?.promptAssistant}>
          <Row
            label="Enhance Prompts"
            hint="Rewrite prompts with the model's guide before they run, unless the composer picks otherwise."
          >
            <Select
              class="w-44"
              label="Enhance Prompts"
              value={enhance.fallback()}
              options={[
                ...LEVELS.map((l) => ({ value: l.id, label: l.name })),
                ...enhance.others().map((s) => ({ value: s.id, label: s.name })),
              ]}
              onChange={(value) => save.mutate({ enhance: value })}
            />
          </Row>
        </Show>
        <SwitchRow
          label="Uncensored"
          hint="Offer uncensored models and allow explicit prompt ideas and Dream themes."
          checked={!!me.data?.access.features?.uncensoredModels}
          onChange={(on) => uncensored.mutate(on)}
        />
      </Group>
      <Group title="Defaults">
        <For each={Object.entries(MODELS)}>
          {([key, m]) => (
            <Row label={m.label} hint={m.hint} stack>
              <ModelSelect
                label={`${m.label} Model`}
                unset="Studio Default"
                value={preferences.data?.[key as ModelKey] ?? ""}
                models={of(m.kind, m.edit)}
                onChange={(id) => save.mutate({ [key]: id })}
              />
            </Row>
          )}
        </For>
        <Row label="Image Count" stack>
          <Select
            class="w-40"
            label="Image Count"
            value={String(preferences.data?.imageCount ?? 0)}
            options={withStudioDefault(COUNTS)}
            onChange={(v) => save.mutate({ imageCount: Number(v) })}
          />
        </Row>
        <Row label="Video Length" stack>
          <Select
            class="w-40"
            label="Video Length"
            value={String(preferences.data?.videoSeconds ?? 0)}
            options={withStudioDefault(LENGTHS)}
            onChange={(v) => save.mutate({ videoSeconds: Number(v) })}
          />
        </Row>
      </Group>
      <Group title="Sign-In">
        <Row label="Name">
          <span class="text-sm text-muted">{me.data?.name}</span>
        </Row>
        <Row
          label="Access"
          hint={
            admin()
              ? "Administrators use everything and manage Studio's settings and accounts."
              : "Your group, set by an administrator, decides the models and features you can use."
          }
        >
          <span class="chip chip--sm chip--default">
            {admin() ? "Administrator" : me.data?.groupName}
          </span>
        </Row>
        <Show when={signIn.data?.mode === "local"}>
          <Row label="Password">
            <Button size="sm" variant="secondary" onClick={() => setChanging(true)}>
              Change
            </Button>
          </Row>
        </Show>
      </Group>
      <Modal open={changing()} onOpenChange={setChanging} title="Change Password" size="sm">
        <ChangePassword onDone={() => setChanging(false)} />
      </Modal>
    </>
  );
}

function ChangePassword(props: { onDone: () => void }) {
  const [busy, setBusy] = createSignal(false);
  const [current, setCurrent] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [error, setError] = createSignal("");
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    setBusy(true);
    changePassword({ current: current(), password: password() })
      .then(props.onDone, (err: Error) => setError(err.message))
      .finally(() => setBusy(false));
  };
  return (
    <form onSubmit={submit} class="space-y-4 px-6 pb-5">
      <TextField
        label="Current Password"
        type="password"
        autocomplete="current-password"
        value={current()}
        onChange={setCurrent}
      />
      <TextField
        label="New Password"
        type="password"
        autocomplete="new-password"
        value={password()}
        onChange={setPassword}
        error={error()}
      />
      <p class="text-xs text-muted">At least 8 characters. Other devices stay signed in.</p>
      <DialogFooter>
        <Button variant="tertiary" onClick={() => props.onDone()}>
          Cancel
        </Button>
        <Button type="submit" disabled={!current() || !password() || busy()}>
          Change Password
        </Button>
      </DialogFooter>
    </form>
  );
}
