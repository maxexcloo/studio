import { createSignal, createUniqueId, Show } from "solid-js";

import { dateTime } from "../../../lib/format";
import { sortedBy } from "../../../lib/sort";
import {
  useMcpTokens,
  useNewToken,
  useRevokeToken,
  useRotateToken,
} from "../../../queries/account";
import { useDeployment } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { CopyButton } from "../../../ui/copy-button";
import { Empty } from "../../../ui/empty";
import { Group, Preview } from "../../../ui/group";
import { DialogFooter, Modal } from "../../../ui/modal";
import { Row } from "../../../ui/row";
import { TextField } from "../../../ui/text-field";

/** MCP: the endpoint AI tools connect to, and the tokens they sign in with. */
export default function Mcp() {
  const deployment = useDeployment();
  const tokens = useMcpTokens();
  const revoke = useRevokeToken();
  const rotate = useRotateToken();
  const [creating, setCreating] = createSignal(false);
  const [opened, setOpened] = createSignal(0);
  const [revoking, setRevoking] = createSignal<{ id: string; label: string }>();
  const [rotating, setRotating] = createSignal<{ id: string; label: string }>();
  const endpoint = () => `${deployment.data?.publicUrl ?? location.origin}/mcp`;
  return (
    <>
      <Group
        title="Endpoint"
        hint="Add this to Claude Desktop or any MCP client, with a token below."
      >
        <Row label={<span class="font-mono text-sm break-all">{endpoint()}</span>}>
          <CopyButton text={endpoint()} />
        </Row>
      </Group>
      <Group title="Tokens">
        <Preview
          items={sortedBy(tokens.data, (t) => t.label)}
          fallback={<Empty>No tokens yet.</Empty>}
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setOpened((n) => n + 1);
                setCreating(true);
              }}
            >
              New Token
            </Button>
          }
        >
          {(t) => (
            <Row label={t.label} hint={`Created ${dateTime(t.createdAt)}`}>
              <Button size="sm" variant="secondary" onClick={() => setRotating(t)}>
                Rotate
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setRevoking(t)}>
                Revoke
              </Button>
            </Row>
          )}
        </Preview>
      </Group>
      {/* Each opening starts afresh, so a token shows once; it stays mounted while closing. */}
      <Show when={opened()} keyed>
        {(_run) => <NewToken open={creating()} onDone={() => setCreating(false)} />}
      </Show>
      <Confirm
        open={!!revoking()}
        onOpenChange={(open) => !open && setRevoking(undefined)}
        title="Revoke Token"
        action="Revoke"
        danger
        onConfirm={() => revoke.mutate(revoking()!.id)}
      >
        MCP clients using {revoking()?.label} lose access immediately.
      </Confirm>
      <Confirm
        open={!!rotating()}
        onOpenChange={(open) => !open && setRotating(undefined)}
        title="Rotate Token"
        action="Rotate"
        danger
        onConfirm={() => rotate.mutate(rotating()!.id)}
      >
        MCP clients using {rotating()?.label} lose access until they have its new token.
      </Confirm>
      <Modal
        open={!!rotate.data}
        onOpenChange={() => rotate.reset()}
        title="Rotate Token"
        size="md"
        footer={
          <DialogFooter>
            <Button onClick={() => rotate.reset()}>Done</Button>
          </DialogFooter>
        }
      >
        <Show when={rotate.data}>{(t) => <Secret token={t().token} />}</Show>
      </Modal>
    </>
  );
}

/** A token's secret, shown once as it is issued and hidden until revealed. */
function Secret(props: { token: string }) {
  const [shown, setShown] = createSignal(false);
  return (
    <div class="space-y-4">
      <p class="text-sm text-muted">Copy it now. It won't be shown again.</p>
      <div class="flex items-center gap-2 rounded-md bg-default px-3 py-2">
        <code class="min-w-0 flex-1 truncate text-sm">
          {shown() ? props.token : "•".repeat(24)}
        </code>
        <Button size="sm" variant="ghost" onClick={() => setShown((on) => !on)}>
          {shown() ? "Hide" : "Show"}
        </Button>
        <CopyButton text={props.token} />
      </div>
    </div>
  );
}

function NewToken(props: { open: boolean; onDone: () => void }) {
  const create = useNewToken();
  const [label, setLabel] = createSignal("");
  const form = createUniqueId();
  return (
    <Modal
      open={props.open}
      onOpenChange={() => props.onDone()}
      title="New Token"
      size="md"
      footer={
        <DialogFooter>
          <Show when={!create.data} fallback={<Button onClick={() => props.onDone()}>Done</Button>}>
            <Button variant="tertiary" onClick={() => props.onDone()}>
              Cancel
            </Button>
            <Button type="submit" form={form} disabled={!label().trim() || create.isPending}>
              Create Token
            </Button>
          </Show>
        </DialogFooter>
      }
    >
      <div class="space-y-4">
        <Show
          when={create.data}
          fallback={
            <form
              id={form}
              class="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                create.mutate(label());
              }}
            >
              <TextField
                label="Name"
                hideLabel
                placeholder="Claude Desktop"
                value={label()}
                onChange={setLabel}
              />
            </form>
          }
        >
          {(t) => <Secret token={t().token} />}
        </Show>
      </div>
    </Modal>
  );
}
