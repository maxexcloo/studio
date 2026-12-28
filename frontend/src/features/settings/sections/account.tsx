import { createSignal, createUniqueId, For, Show, untrack } from "solid-js";

import { api } from "../../../api/client";
import { touchOnly } from "../../../lib/viewport";
import { changePassword, changeUsername, useResetPreferences } from "../../../queries/account";
import {
  hasPlugin,
  isAdmin,
  useDeployment,
  useMe,
  usePreferences,
  useSavePreferences,
  useSetUncensored,
} from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Checkbox } from "../../../ui/checkbox";
import { confirmAction } from "../../../ui/dialogs";
import { Group } from "../../../ui/group";
import { DialogFooter, Modal } from "../../../ui/modal";
import { Row } from "../../../ui/row";
import { Select } from "../../../ui/select";
import { SwitchRow } from "../../../ui/switch";
import { TextField } from "../../../ui/text-field";
import { useEnhance } from "../../composer/enhance";
import { Sessions } from "./sessions";
import { SharedLinks } from "./shared-links";

/** Account: what Studio offers this person, who is signed in and where, their gallery's export and what they have shared. */
export default function Account() {
  const me = useMe();
  const deployment = useDeployment();
  const preferences = usePreferences();
  const save = useSavePreferences();
  const enhance = useEnhance();
  const uncensored = useSetUncensored();
  const reset = useResetPreferences();
  const [changing, setChanging] = createSignal(false);
  const [renaming, setRenaming] = createSignal(false);
  const [opened, setOpened] = createSignal(0);
  const admin = () => isAdmin(me);
  const stays = () =>
    hasPlugin(me, "chat") ? "gallery, chats and library stay." : "gallery and library stay.";
  return (
    <>
      <Group title="Content">
        <Show when={hasPlugin(me, "chat") && me.data?.access.features?.promptAssistant}>
          <Row
            label="Enhance Prompts"
            hint="Rewrites each prompt to suit its model."
            stack
            onDefault={
              enhance.fallback() !== enhance.standard()
                ? () => save.mutate({ enhance: enhance.standard() })
                : undefined
            }
          >
            <Select
              hideLabel
              label="Enhance Prompts"
              value={enhance.fallback()}
              options={enhance.levels().map((l) => ({
                value: l.id,
                label: l.name,
                description: l.hint,
                section: l.section,
              }))}
              onChange={(value) => save.mutate({ enhance: value })}
            />
          </Row>
          <Row
            label="Enhance Add-Ons"
            hint="Extras applied on top of Enhance Prompts."
            stack
            onDefault={
              enhance.addOnsFallback().join() !== enhance.addOnsStandard().join()
                ? () => save.mutate({ enhanceAddOns: enhance.addOnsStandard() })
                : undefined
            }
          >
            <div class="flex flex-col">
              <For each={enhance.addOns()} keyed={(a) => a.id}>
                {(a) => (
                  <Checkbox
                    label={a().name}
                    checked={enhance.addOnsFallback().includes(a().id)}
                    onChange={(on) => {
                      const ticked = enhance.addOnsFallback();
                      save.mutate({
                        enhanceAddOns: on
                          ? [...ticked, a().id]
                          : ticked.filter((id) => id !== a().id),
                      });
                    }}
                  />
                )}
              </For>
            </div>
          </Row>
        </Show>
        <Show when={!touchOnly}>
          <SwitchRow
            label="Enter to Generate"
            hint="Enter generates and Shift+Enter starts a new line."
            checked={preferences.data?.enterToGenerate ?? true}
            onChange={(enterToGenerate) => save.mutate({ enterToGenerate })}
            onDefault={
              preferences.data?.enterToGenerate === false
                ? () => save.mutate({ enterToGenerate: true })
                : undefined
            }
          />
        </Show>
        <SwitchRow
          label="Recent Prompts"
          hint="Keeps your prompts for the composer's Recent, where Clear All forgets them."
          checked={preferences.data?.promptHistory ?? false}
          onChange={(promptHistory) => save.mutate({ promptHistory })}
          onDefault={
            preferences.data?.promptHistory
              ? () => save.mutate({ promptHistory: false })
              : undefined
          }
        />
        <Show
          when={
            me.data?.access.features?.uncensoredModels ||
            me.data?.access.off?.includes("uncensoredModels")
          }
        >
          <SwitchRow
            label="Uncensored"
            hint={`Offers uncensored models${[
              hasPlugin(me, "taste") && "prompt ideas",
              hasPlugin(me, "dream") && "Dream themes",
            ]
              .filter(Boolean)
              .map((what, i) => `${i ? " and " : " and allows explicit "}${what}`)
              .join("")}.`}
            checked={!!me.data?.access.features?.uncensoredModels}
            onChange={(on) => uncensored.mutate(on)}
          />
        </Show>
        <Show when={me.data?.access.features?.uncensoredModels}>
          <SwitchRow
            label="Uncensored Writing"
            hint="Writes prompts, titles and ideas with an uncensored text model first."
            checked={preferences.data?.uncensoredWriting ?? false}
            onChange={(uncensoredWriting) => save.mutate({ uncensoredWriting })}
            onDefault={
              preferences.data?.uncensoredWriting
                ? () => save.mutate({ uncensoredWriting: false })
                : undefined
            }
          />
        </Show>
      </Group>
      <Show when={deployment.isSuccess && !deployment.data.singleUser}>
        <Sessions />
        <Group title="Sign-In">
          <Row
            label="Access"
            hint={
              admin()
                ? "Full access, including Studio's settings and accounts."
                : "Your group sets the models and features you can use."
            }
          >
            <span class="text-sm text-muted">{admin() ? "Administrator" : me.data?.groupName}</span>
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
          <Row
            label={me.data?.password ? "Username" : "Name"}
            hint={
              me.data?.password
                ? "The name you sign in with."
                : "The name your sign-in gives Studio."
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
        </Group>
      </Show>
      <Group title="Gallery">
        <Row label="Export Gallery" hint="Downloads a ZIP of everything you haven't disliked.">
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
      <Show when={hasPlugin(me, "shares")}>
        <SharedLinks />
      </Show>
      <Group title="Danger Zone">
        <Row
          label="Reset All Settings"
          hint={`Returns your settings to Studio's defaults; your ${stays()}`}
        >
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              confirmAction({
                title: "Reset All Settings",
                action: "Reset",
                body: `Your Appearance, Models and other settings return to Studio's defaults. Your ${stays()}`,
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
      onOpenChange={(open) => !open && props.onDone()}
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
            Save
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
          placeholder="At least 8 characters"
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
      onOpenChange={(open) => !open && props.onDone()}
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
            Save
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
