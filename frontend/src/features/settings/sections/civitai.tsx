import { createSignal, createUniqueId, Show } from "solid-js";

import { ago } from "../../../lib/format";
import {
  useCivitaiSync,
  useConnectCivitai,
  useDisconnectCivitai,
  useSyncCivitai,
} from "../../../queries/browse";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { Group } from "../../../ui/group";
import { DialogFooter, Modal } from "../../../ui/modal";
import { Row } from "../../../ui/row";
import { TextField } from "../../../ui/text-field";

/** Civitai: the account's own Civitai account, whose collections its lists sync with. */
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
      <Group
        title="Lists"
        hint="Your lists and your Civitai collections of the same names hold the same items."
      >
        <Show when={sync.data}>
          {(s) => (
            <Show
              when={s().username}
              fallback={
                <Row label="Civitai Account">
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
                  disabled={s().syncing}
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
        Your lists and your Civitai collections stay as they are, and stop syncing.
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
      onOpenChange={() => props.onDone()}
      title="Connect Civitai"
      size="md"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onDone()}>
            Cancel
          </Button>
          <Button type="submit" form={form} disabled={!key().trim() || connect.isPending}>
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
