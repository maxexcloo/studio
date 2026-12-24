import { Eye, RefreshCw, Trash2 } from "lucide";
import { createSignal, createUniqueId, Show } from "solid-js";

import { MAX_TOKEN_NAME } from "../../../api/types.gen";
import { dateTime } from "../../../lib/format";
import { sortedBy } from "../../../lib/sort";
import {
  useMcpTokens,
  useNewToken,
  useRevokeToken,
  useRotateToken,
  useShowToken,
} from "../../../queries/account";
import { hasPlugin, useDeployment, useMe } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { CopyButton } from "../../../ui/copy-button";
import { Group, Preview, RecordRow } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { DialogFooter, Modal } from "../../../ui/modal";
import { Row } from "../../../ui/row";
import { TextField } from "../../../ui/text-field";
import { Servers } from "./mcp-servers";

/** MCP: the endpoint AI tools connect to, the tokens they sign in with, and the servers Chat calls. */
export default function Mcp() {
  const deployment = useDeployment();
  const me = useMe();
  const tokens = useMcpTokens();
  const revoke = useRevokeToken();
  const rotate = useRotateToken();
  const show = useShowToken();
  const [viewing, setViewing] = createSignal("");
  const secret = () => (rotate.data ?? show.data)?.token;
  const hide = () => {
    rotate.reset();
    show.reset();
  };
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
      <Show when={hasPlugin(me, "chat")}>
        <Servers />
      </Show>
      <Group title="Tokens">
        <Preview
          items={sortedBy(tokens.data, (t) => t.label)}
          empty="No Tokens"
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
            <RecordRow
              name={t.label}
              meta={`Created ${dateTime(t.createdAt)}`}
              menu={[
                {
                  label: "Rotate",
                  description: "Replaces the token's secret.",
                  icon: <Icon of={RefreshCw} />,
                  onSelect: () => setRotating(t),
                },
                ...(t.kept
                  ? [
                      {
                        label: "Show…",
                        description: "Reveals the token's secret.",
                        icon: <Icon of={Eye} />,
                        onSelect: () => {
                          setViewing(t.label);
                          show.mutate(t.id);
                        },
                      },
                    ]
                  : []),
                {
                  label: "Revoke",
                  description: "Clients lose access.",
                  icon: <Icon of={Trash2} />,
                  danger: true,
                  divider: true,
                  onSelect: () => setRevoking(t),
                },
              ]}
            />
          )}
        </Preview>
      </Group>
      {/* Each opening starts afresh; it stays mounted while closing. */}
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
        onConfirm={() => {
          setViewing(rotating()!.label);
          rotate.mutate(rotating()!.id);
        }}
      >
        MCP clients using {rotating()?.label} lose access until they have its new token.
      </Confirm>
      <Modal
        open={!!secret()}
        onOpenChange={hide}
        title={viewing()}
        size="md"
        footer={
          <DialogFooter>
            <Button onClick={hide}>Done</Button>
          </DialogFooter>
        }
      >
        <Show when={secret()}>{(token) => <Secret token={token()} />}</Show>
      </Modal>
    </>
  );
}

/** A token's secret, hidden until revealed. */
function Secret(props: { token: string }) {
  const [shown, setShown] = createSignal(false);
  return (
    <div class="flex items-center gap-2 rounded-md bg-default px-3 py-2">
      <code class="min-w-0 flex-1 truncate text-sm">{shown() ? props.token : "•".repeat(24)}</code>
      <Button size="sm" variant="ghost" onClick={() => setShown((on) => !on)}>
        {shown() ? "Hide" : "Show"}
      </Button>
      <CopyButton text={props.token} />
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
                maxLength={MAX_TOKEN_NAME}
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
