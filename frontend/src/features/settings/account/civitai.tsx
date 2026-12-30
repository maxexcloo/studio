import { createSignal, createUniqueId, Show } from "solid-js";

import { ago } from "../../../lib/values/format";
import { Button } from "../../../ui/buttons/button";
import { Confirm } from "../../../ui/dialogs/confirm";
import { TextField } from "../../../ui/fields/text-field";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { Group } from "../../../ui/rows/group";
import { Row } from "../../../ui/rows/row";
import {
  useCivitaiSync,
  useConnectCivitai,
  useDisconnectCivitai,
  useSyncCivitai,
} from "../../civitai/queries";

/** Settings › Connections: the account's own outside accounts, Civitai's, whose collections Studio's sync with. */
export default function Civitai() {
  const sync = useCivitaiSync();
  const now = useSyncCivitai();
  const disconnect = useDisconnectCivitai();
  const [connecting, setConnecting] = createSignal(false);
  const [opened, setOpened] = createSignal(0);
  const [leaving, setLeaving] = createSignal(false);
  const state = () => {
    const s = sync.data;
    if (!s || s.syncing) return "Syncing…";
    if (s.failed) return s.failed;
    if (!s.syncedAt) return undefined;
    const age = ago(s.syncedAt);
    return `Synced ${age === "now" ? "now" : `${age} ago`}`;
  };
  return (
    <>
      <Group title="Civitai">
        <Show when={sync.data}>
          {(s) => (
            <Show
              when={s().username}
              fallback={
                <Row label="Account" hint="Syncs your Civitai collections with Studio's.">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setOpened((n) => n + 1);
                      setConnecting(true);
                    }}
                  >
                    Connect
                  </Button>
                </Row>
              }
            >
              <Row label={s().username} hint={state()}>
                <Button
                  size="sm"
                  variant="secondary"
                  pending={s().syncing || now.isPending}
                  onClick={() => now.mutate()}
                >
                  Sync Now
                </Button>
                <Button size="sm" variant="tertiary" onClick={() => setLeaving(true)}>
                  Disconnect
                </Button>
              </Row>
            </Show>
          )}
        </Show>
      </Group>
      {/* Each opening starts afresh; it stays mounted while closing. */}
      <Show when={opened()} keyed>
        {(_run) => <Connect open={connecting()} onDone={() => setConnecting(false)} />}
      </Show>
      <Confirm
        open={leaving()}
        onOpenChange={setLeaving}
        title="Disconnect Civitai"
        action="Disconnect"
        danger
        onConfirm={() => disconnect.mutate()}
      >
        Your collections here and on Civitai stay as they are, and stop syncing.
      </Confirm>
    </>
  );
}

function Connect(props: { open: boolean; onDone: () => void }) {
  const connect = useConnectCivitai(() => props.onDone());
  const [key, setKey] = createSignal("");
  const form = createUniqueId();
  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => !open && props.onDone()}
      title="Connect Civitai"
      size="md"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onDone()}>
            Cancel
          </Button>
          <Button type="submit" form={form} pending={connect.isPending} disabled={!key().trim()}>
            Connect
          </Button>
        </DialogFooter>
      }
    >
      <form
        id={form}
        onSubmit={(e) => {
          e.preventDefault();
          connect.mutate(key());
        }}
      >
        <TextField
          label="API Key"
          hideLabel
          type="password"
          autocomplete="off"
          autofocus
          placeholder="API Key From Your Civitai Account Settings"
          value={key()}
          onChange={setKey}
          error={connect.error?.message}
        />
      </form>
    </Modal>
  );
}
