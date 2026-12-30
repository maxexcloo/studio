import { createSignal, createUniqueId, Show } from "solid-js";

import {
  MAX_ACCOUNT_NAME,
  MAX_SUBJECT,
  MAX_USERNAME,
  type StoreAdminAccount,
} from "../../../api/types.gen";
import { useAdminChange } from "../../../queries/admin";
import { useSignInInfo } from "../../../queries/settings";
import { Button } from "../../../ui/buttons/button";
import { Select } from "../../../ui/fields/select";
import { TextField } from "../../../ui/fields/text-field";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { CopyButton } from "../../../ui/notices/copy-button";
import { Labelled } from "../../../ui/rows/group";

export type Dialog = {
  kind:
    | "new"
    | "rename"
    | "password"
    | "settings"
    | "gallery"
    | "delete"
    | "disable"
    | "role"
    | "taste";
  account?: StoreAdminAccount;
};
/** A readable generated password, shown once. */
const generate = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(3)), (n) => n.toString(36).slice(0, 5)).join(
    "-",
  );

const TITLES = { new: "New User", rename: "Rename", password: "Set Password" };
const ACTIONS = { new: "Create", rename: "Rename", password: "Save" };

/** New User, Rename and Set Password, with a typed password or a generated one, which shows once. */
export function AccountForm(props: {
  open: boolean;
  dialog: Dialog;
  groups: string[];
  groupId: (name: string) => string;
  defaultGroup: string;
  onDone: () => void;
}) {
  const change = useAdminChange();
  const form = createUniqueId();
  const kind = () => props.dialog.kind as keyof typeof TITLES;
  const [name, setName] = createSignal(() => props.dialog.account?.name ?? "");
  const [group, setGroup] = createSignal(() => props.defaultGroup);
  const [subject, setSubject] = createSignal("");
  const [typed, setTyped] = createSignal("");
  const [password, setPassword] = createSignal<string>();
  const info = useSignInInfo();
  const local = () => info.data?.mode === "local";
  // A password account's name is the username it signs in with.
  const username = () => kind() === "rename" && !!props.dialog.account?.password;
  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    const d = props.dialog,
      generated =
        d.kind === "rename" || (d.kind === "new" && !local()) || typed() ? undefined : generate();
    try {
      await (d.kind === "new"
        ? change.mutate({
            op: "create",
            account: {
              name: name().trim(),
              subject: subject().trim(),
              groupId: props.groupId(group()),
              role: "user",
              password: typed() || generated,
            },
          })
        : change.mutate({
            op: "update",
            id: d.account!.id,
            account:
              d.kind === "rename" ? { name: name().trim() } : { password: typed() || generated },
          }));
    } catch {
      return; // The failure shows as a notice; the dialog stays for another try.
    }
    if (generated) setPassword(generated);
    else props.onDone();
  };
  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => !open && props.onDone()}
      title={TITLES[kind()]}
      size="md"
      footer={
        <DialogFooter>
          <Show when={!password()} fallback={<Button onClick={() => props.onDone()}>Done</Button>}>
            <Button variant="tertiary" onClick={() => props.onDone()}>
              Cancel
            </Button>
            <Button
              type="submit"
              form={form}
              disabled={
                change.isPending ||
                (kind() !== "password" && !name().trim()) ||
                (kind() === "new" && !subject().trim())
              }
            >
              {ACTIONS[kind()]}
            </Button>
          </Show>
        </DialogFooter>
      }
    >
      <div class="space-y-4">
        <Show
          when={password()}
          fallback={
            <form id={form} class="space-y-4" onSubmit={submit}>
              <Show when={kind() !== "password"}>
                <div class="space-y-1.5">
                  <TextField
                    label={username() ? "Username" : "Name"}
                    hideLabel={kind() === "rename"}
                    maxLength={username() ? MAX_USERNAME : MAX_ACCOUNT_NAME}
                    value={name()}
                    onChange={setName}
                  />
                  <Show when={username()}>
                    <p class="text-xs text-muted">
                      Letters, digits, dots, dashes or underscores. {props.dialog.account!.name}{" "}
                      signs in with it.
                    </p>
                  </Show>
                </div>
              </Show>
              <Show when={kind() === "new"}>
                <div class="space-y-1.5">
                  <TextField
                    label={local() ? "Username" : "Sign-In Identity"}
                    maxLength={local() ? MAX_USERNAME : MAX_SUBJECT}
                    value={subject()}
                    onChange={setSubject}
                  />
                  <p class="text-xs text-muted">
                    {local()
                      ? "Letters, digits, dots, dashes or underscores."
                      : "The single sign-on subject this account signs in as."}
                  </p>
                </div>
                <Labelled label="Group">
                  <Select
                    hideLabel
                    label="Group"
                    value={group()}
                    options={props.groups}
                    onChange={setGroup}
                  />
                  <p class="text-xs text-muted">Sets the models and features they can use.</p>
                </Labelled>
              </Show>
              <Show when={kind() === "password" || (kind() === "new" && local())}>
                <div class="space-y-1.5">
                  <TextField
                    label="Password"
                    hideLabel={kind() === "password"}
                    autocomplete="off"
                    placeholder="Generated"
                    value={typed()}
                    onChange={setTyped}
                  />
                  <p class="text-xs text-muted">
                    {kind() === "password"
                      ? `At least 8 characters, or leave it empty and Studio makes one and shows it once. ${props.dialog.account!.name} is signed out everywhere.`
                      : "At least 8 characters, or leave it empty and Studio makes one and shows it once."}
                  </p>
                </div>
              </Show>
            </form>
          }
        >
          {(p) => (
            <>
              <p class="text-sm text-muted">
                Give this password to {name() || props.dialog.account?.name}. Studio shows it only
                once.
              </p>
              <div class="flex items-center gap-2 rounded-md bg-default px-3 py-2">
                <code class="min-w-0 flex-1 truncate text-base">{p()}</code>
                <CopyButton text={p()} />
              </div>
            </>
          )}
        </Show>
      </div>
    </Modal>
  );
}
