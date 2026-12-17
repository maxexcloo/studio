import { createSignal, Show } from "solid-js";

import { dayLabel } from "../../../lib/format";
import { sortedBy } from "../../../lib/sort";
import { useMcpTokens, useNewToken, useRevokeToken } from "../../../queries/account";
import { useDeployment } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { CopyButton } from "../../../ui/copy-button";
import { Empty } from "../../../ui/empty";
import { Group } from "../../../ui/group";
import { DialogFooter, Modal } from "../../../ui/modal";
import { Row } from "../../../ui/row";
import { TextField } from "../../../ui/text-field";
import { Preview } from "../form";

/** MCP: the endpoint AI tools connect to, and the tokens they sign in with. */
export default function Mcp() {
  const deployment = useDeployment();
  const tokens = useMcpTokens();
  const revoke = useRevokeToken();
  const [creating, setCreating] = createSignal(false);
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
      <Group
        title="Tokens"
        action={
          <Button size="sm" variant="secondary" onClick={() => setCreating(true)}>
            New Token
          </Button>
        }
      >
        <Preview
          items={sortedBy(tokens.data, (t) => t.label)}
          fallback={<Empty>No tokens yet.</Empty>}
        >
          {(t) => (
            <Row label={t.label} hint={`Created ${dayLabel(t.createdAt)}`}>
              <Button size="sm" variant="secondary" onClick={() => setRevoking(t)}>
                Revoke
              </Button>
            </Row>
          )}
        </Preview>
      </Group>
      <Modal open={creating()} onOpenChange={setCreating} title="New Token" size="md">
        <NewToken onDone={() => setCreating(false)} />
      </Modal>
      <Confirm
        open={!!revoking()}
        onOpenChange={(open) => !open && setRevoking(undefined)}
        title="Revoke Token"
        action="Revoke"
        danger
        onConfirm={() => revoke.mutate(revoking()!.id)}
      >
        MCP clients using {revoking()?.label} lose access at once.
      </Confirm>
    </>
  );
}

function NewToken(props: { onDone: () => void }) {
  const create = useNewToken();
  const [label, setLabel] = createSignal("");
  return (
    <div class="space-y-4">
      <Show
        when={create.data}
        fallback={
          <form
            class="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate(label());
            }}
          >
            <TextField
              label="Name"
              placeholder="Claude Desktop"
              value={label()}
              onChange={setLabel}
            />
            <DialogFooter>
              <Button variant="tertiary" onClick={() => props.onDone()}>
                Cancel
              </Button>
              <Button type="submit" disabled={!label().trim() || create.isPending}>
                Create Token
              </Button>
            </DialogFooter>
          </form>
        }
      >
        {(t) => (
          <>
            <p class="text-sm text-muted">Copy it now: Studio shows a token only once.</p>
            <div class="flex items-center gap-2 rounded-md bg-default px-3 py-2">
              <code class="min-w-0 flex-1 truncate text-sm">{t().token}</code>
              <CopyButton text={t().token} />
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
