import { createSignal, Show } from "solid-js";

import type { StoreAdminAccount } from "../../../api/types.gen";
import { useAdminChange } from "../../../queries/admin";
import { Button } from "../../../ui/button";
import { DialogFooter } from "../../../ui/modal";
import { Select } from "../../../ui/select";
import { TextField } from "../../../ui/text-field";
import { CopyButton } from "../form";

export type Dialog = {
  kind: "new" | "rename" | "password" | "settings" | "gallery" | "delete" | "disable";
  account?: StoreAdminAccount;
};
/** A readable generated password, shown once. */
const generate = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(3)), (n) => n.toString(36).slice(0, 5)).join(
    "-",
  );

/** New User, Rename and Set Password; a generated password shows once. */
export function AccountForm(props: {
  dialog: Dialog;
  groups: string[];
  groupId: (name: string) => string;
  defaultGroup: string;
  onDone: () => void;
}) {
  const change = useAdminChange();
  const [name, setName] = createSignal(() => props.dialog.account?.name ?? "");
  const [group, setGroup] = createSignal(() => props.defaultGroup);
  const [password, setPassword] = createSignal<string>();
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const d = props.dialog,
      generated = d.kind === "rename" ? undefined : generate();
    const done = () => (generated ? setPassword(generated) : props.onDone());
    if (d.kind === "new")
      change.mutate({
        op: "create",
        account: {
          name: name(),
          groupId: props.groupId(group()),
          role: "user",
          password: generated,
        },
      });
    else
      change.mutate({
        op: "update",
        id: d.account!.id,
        account: d.kind === "rename" ? { name: name() } : { password: generated },
      });
    done();
  };
  return (
    <div class="space-y-4 px-6 pb-5">
      <Show
        when={password()}
        fallback={
          <form class="space-y-4" onSubmit={submit}>
            <Show when={props.dialog.kind !== "password"}>
              <TextField label="Name" value={name()} onChange={setName} />
            </Show>
            <Show when={props.dialog.kind === "new"}>
              <div class="space-y-1.5">
                <p class="label">Group</p>
                <Select label="Group" value={group()} options={props.groups} onChange={setGroup} />
              </div>
            </Show>
            <Show when={props.dialog.kind === "password"}>
              <p class="text-sm text-muted">
                Studio makes a new password for {props.dialog.account!.name} and shows it once.
                Their other sessions end.
              </p>
            </Show>
            <DialogFooter>
              <Button variant="tertiary" onClick={() => props.onDone()}>
                Cancel
              </Button>
              <Button type="submit" disabled={props.dialog.kind !== "password" && !name().trim()}>
                {
                  { new: "Create User", rename: "Rename", password: "Set Password" }[
                    props.dialog.kind as "new"
                  ]
                }
              </Button>
            </DialogFooter>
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
            <DialogFooter>
              <Button onClick={() => props.onDone()}>Done</Button>
            </DialogFooter>
          </>
        )}
      </Show>
    </div>
  );
}
