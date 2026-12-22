import { createSignal, createUniqueId, Show, untrack } from "solid-js";

import { api } from "../../../api/client";
import { firstLine, recordLine } from "../../../lib/record-line";
import { touchOnly } from "../../../lib/viewport";
import { useForgetRecent, usePromptCount } from "../../../queries/composer";
import {
  changePassword,
  changeUsername,
  hasPlugin,
  isAdmin,
  useMe,
  usePreferences,
  useResetPreferences,
  useSavePreferences,
  useSetUncensored,
} from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { confirmAction } from "../../../ui/dialogs";
import { Group } from "../../../ui/group";
import { DialogFooter, Modal } from "../../../ui/modal";
import { Row } from "../../../ui/row";
import { Select } from "../../../ui/select";
import { SwitchRow } from "../../../ui/switch";
import { TextField } from "../../../ui/text-field";
import { LEVELS, useEnhance } from "../../composer/enhance";
import { Sessions } from "./sessions";

/** Account: what Studio offers this person, their gallery's export, and who is signed in and where. */
export default function Account() {
  const me = useMe();
  const preferences = usePreferences();
  const save = useSavePreferences();
  const enhance = useEnhance();
  const uncensored = useSetUncensored();
  const recent = usePromptCount();
  const forget = useForgetRecent();
  const reset = useResetPreferences();
  const [changing, setChanging] = createSignal(false);
  const [renaming, setRenaming] = createSignal(false);
  const [opened, setOpened] = createSignal(0);
  const admin = () => isAdmin(me);
  return (
    <>
      <Group title="Content">
        <Show when={hasPlugin(me, "chat") && me.data?.access.features?.promptAssistant}>
          <Row
            label="Enhance Prompts"
            hint="Rewrite each prompt to suit its model before it runs. AI Tools in the composer can change it for one prompt."
            stack
          >
            <Select
              label="Enhance Prompts"
              value={enhance.fallback()}
              options={[
                ...LEVELS.map((l) => ({ value: l.id, label: l.name, description: l.hint })),
                ...enhance.others().map((s) => ({
                  value: s.id,
                  label: s.name,
                  description: recordLine(s.description, firstLine(s.instruction)),
                })),
              ]}
              onChange={(value) => save.mutate({ enhance: value })}
            />
          </Row>
        </Show>
        <SwitchRow
          label="Keep Recent Prompts"
          hint="Offer your recent prompts in the composer."
          checked={preferences.data?.promptHistory ?? true}
          onChange={(promptHistory) => save.mutate({ promptHistory })}
        />
        <Row label="Recent Prompts" hint="How many are kept. Clearing leaves pinned ones.">
          <span class="text-sm text-muted tabular-nums">{recent.data?.count}</span>
          <Button
            size="sm"
            variant="secondary"
            disabled={!recent.data?.count}
            onClick={() =>
              confirmAction({
                title: "Clear Recent Prompts",
                action: "Clear All",
                body: "Your recent prompts are forgotten. Pinned ones stay.",
                danger: true,
                run: () => forget.mutate(),
              })
            }
          >
            Clear All
          </Button>
        </Row>
        <Show when={!touchOnly}>
          <SwitchRow
            label="Enter to Generate"
            hint="Enter generates and Shift+Enter starts a new line."
            checked={preferences.data?.enterToGenerate ?? true}
            onChange={(enterToGenerate) => save.mutate({ enterToGenerate })}
          />
        </Show>
        <SwitchRow
          label="Uncensored"
          hint="Offer uncensored models and allow explicit prompt ideas and Dream themes."
          checked={!!me.data?.access.features?.uncensoredModels}
          onChange={(on) => uncensored.mutate(on)}
        />
      </Group>
      <Group title="Gallery">
        <Row label="Export Gallery" hint="Download a ZIP of everything you haven't disliked.">
          <Button
            as="a"
            size="sm"
            variant="secondary"
            href={api.url("GET /api/gallery/export")}
            download
          >
            Export
          </Button>
        </Row>
      </Group>
      <Group title="Sign-In">
        <Row
          label="Access"
          hint={
            admin()
              ? "Full access, including Studio's settings and accounts."
              : "Your group sets the models and features you can use. An admin can change it."
          }
        >
          <span class="text-sm text-muted">{admin() ? "Administrator" : me.data?.groupName}</span>
        </Row>
        <Row
          label={me.data?.password ? "Username" : "Name"}
          hint={
            me.data?.password ? "The name you sign in with." : "The name your sign-in gives Studio."
          }
        >
          <span class="text-sm text-muted">{me.data?.name}</span>
          <Show when={me.data?.password}>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setOpened((n) => n + 1);
                setRenaming(true);
              }}
            >
              Change
            </Button>
          </Show>
        </Row>
        <Show when={me.data?.password}>
          <Row label="Password" hint="Changing it signs your other devices out.">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setOpened((n) => n + 1);
                setChanging(true);
              }}
            >
              Change
            </Button>
          </Row>
        </Show>
      </Group>
      <Sessions />
      <Group title="Danger Zone">
        <Row
          label="Reset All Settings"
          hint="Returns every setting of yours to Studio's defaults. Your gallery, chats and library stay."
        >
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              confirmAction({
                title: "Reset All Settings",
                action: "Reset",
                body: "Your Appearance, Defaults and other settings return to Studio's defaults. Your gallery, chats and library stay.",
                danger: true,
                run: () => reset.mutate(),
              })
            }
          >
            Reset
          </Button>
        </Row>
      </Group>
      {/* Each opening starts with empty fields; it stays mounted while closing. */}
      <Show when={opened()} keyed>
        {(_run) => (
          <>
            <ChangePassword open={changing()} onDone={() => setChanging(false)} />
            <ChangeUsername
              open={renaming()}
              name={me.data?.name ?? ""}
              onDone={() => setRenaming(false)}
            />
          </>
        )}
      </Show>
    </>
  );
}

function ChangePassword(props: { open: boolean; onDone: () => void }) {
  const [busy, setBusy] = createSignal(false);
  const [current, setCurrent] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [confirm, setConfirm] = createSignal("");
  const [error, setError] = createSignal("");
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    setBusy(true);
    changePassword({ current: current(), password: password() })
      .then(props.onDone, (err: Error) => setError(err.message))
      .finally(() => setBusy(false));
  };
  const form = createUniqueId();
  return (
    <Modal
      open={props.open}
      onOpenChange={() => props.onDone()}
      title="Change Password"
      size="sm"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onDone()}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={form}
            disabled={!current() || !password() || confirm() !== password() || busy()}
          >
            Change Password
          </Button>
        </DialogFooter>
      }
    >
      <form id={form} onSubmit={submit} class="space-y-4">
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
        <TextField
          label="Confirm New Password"
          type="password"
          autocomplete="new-password"
          value={confirm()}
          onChange={setConfirm}
        />
        <p class="text-xs text-muted">At least 8 characters. Your other devices are signed out.</p>
      </form>
    </Modal>
  );
}

function ChangeUsername(props: { open: boolean; name: string; onDone: () => void }) {
  const [busy, setBusy] = createSignal(false);
  const [username, setUsername] = createSignal(untrack(() => props.name));
  const [current, setCurrent] = createSignal("");
  const [error, setError] = createSignal("");
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    setBusy(true);
    changeUsername({ current: current(), username: username() })
      .then(props.onDone, (err: Error) => setError(err.message))
      .finally(() => setBusy(false));
  };
  const form = createUniqueId();
  return (
    <Modal
      open={props.open}
      onOpenChange={() => props.onDone()}
      title="Change Username"
      size="sm"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onDone()}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={form}
            disabled={
              !username().trim() || username().trim() === props.name || !current() || busy()
            }
          >
            Change Username
          </Button>
        </DialogFooter>
      }
    >
      <form id={form} onSubmit={submit} class="space-y-4">
        <TextField
          label="Username"
          autocomplete="username"
          value={username()}
          onChange={setUsername}
        />
        <TextField
          label="Current Password"
          type="password"
          autocomplete="current-password"
          value={current()}
          onChange={setCurrent}
          error={error()}
        />
      </form>
    </Modal>
  );
}
