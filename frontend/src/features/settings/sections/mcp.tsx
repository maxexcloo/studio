import { createSignal, createUniqueId, Show } from "solid-js";

import { dateTime } from "../../../lib/format";
import { sortedBy } from "../../../lib/sort";
import { useMcpTokens, useNewToken, useRevokeToken } from "../../../queries/account";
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
  const [creating, setCreating] = createSignal(false);
  const [opened, setOpened] = createSignal(0);
  const [revoking, setRevoking] = createSignal<{ id: string; label: string }>();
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
    </>
  );
}

function NewToken(props: { open: boolean; onDone: () => void }) {
  const create = useNewToken();
  const [label, setLabel] = createSignal("");
  const [shown, setShown] = createSignal(false);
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
          {(t) => (
            <>
              <p class="text-sm text-muted">Copy it now. It won't be shown again.</p>
              <div class="flex items-center gap-2 rounded-md bg-default px-3 py-2">
                <code class="min-w-0 flex-1 truncate text-sm">
                  {shown() ? t().token : "•".repeat(24)}
                </code>
                <Button size="sm" variant="ghost" onClick={() => setShown((on) => !on)}>
                  {shown() ? "Hide" : "Show"}
                </Button>
                <CopyButton text={t().token} />
              </div>
            </>
          )}
        </Show>
      </div>
    </Modal>
  );
}
