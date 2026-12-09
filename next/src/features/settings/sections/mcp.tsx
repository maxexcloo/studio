import { createSignal, Show } from "solid-js";

import { dayLabel } from "../../../lib/format";
import { useMcpTokens, useNewToken, useRevokeToken } from "../../../queries/account";
import { useDeployment } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Modal } from "../../../ui/modal";
import { TextField } from "../../../ui/text-field";
import { CopyButton, Group, Preview, Row } from "../form";

/** MCP: the endpoint AI tools connect to, and the tokens they sign in with. */
export default function Mcp() {
  const deployment = useDeployment();
  const tokens = useMcpTokens();
  const revoke = useRevokeToken();
  const [creating, setCreating] = createSignal(false);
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
          <Button size="sm" variant="tertiary" onClick={() => setCreating(true)}>
            New Token…
          </Button>
        }
      >
        <Preview
          items={tokens.data ?? []}
          fallback={<p class="py-4 text-sm text-muted">No tokens yet.</p>}
        >
          {(t) => (
            <Row label={t.label} hint={`Created ${dayLabel(t.createdAt)}`}>
              <Button size="sm" variant="secondary" onClick={() => revoke.mutate(t.id)}>
                Revoke
              </Button>
            </Row>
          )}
        </Preview>
      </Group>
      <Modal
        open={creating()}
        onOpenChange={setCreating}
        title="New Token"
        class="w-[min(28rem,calc(100vw-2rem))]"
      >
        <NewToken onDone={() => setCreating(false)} />
      </Modal>
    </>
  );
}

function NewToken(props: { onDone: () => void }) {
  const create = useNewToken();
  const [label, setLabel] = createSignal("");
  return (
    <div class="space-y-4 px-6 pb-5">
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
            <div class="flex justify-end gap-2">
              <Button variant="tertiary" onClick={() => props.onDone()}>
                Cancel
              </Button>
              <Button type="submit" disabled={!label().trim() || create.isPending}>
                Create Token
              </Button>
            </div>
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
            <div class="flex justify-end">
              <Button onClick={() => props.onDone()}>Done</Button>
            </div>
          </>
        )}
      </Show>
    </div>
  );
}
