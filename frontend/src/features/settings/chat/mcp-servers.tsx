import { Pencil, SquareCheck, Trash2, UsersRound, Wrench } from "lucide";
import { createSignal, createUniqueId, Show, untrack } from "solid-js";

import { MAX_SERVER_NAME, type McpOutsideServer } from "../../../api/types.gen";
import { useMcpServers } from "../../../queries/account/mcp";
import { isAdmin, useDeployment, useMe } from "../../../queries/account/settings";
import { Button } from "../../../ui/buttons/button";
import { Confirm } from "../../../ui/dialogs/confirm";
import { TextField } from "../../../ui/fields/text-field";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { Icon } from "../../../ui/marks/icon";
import { Group, Preview, RecordRow } from "../../../ui/rows/group";
import { useRemoveServer, useSaveServer, useShareServer, useTickServer } from "./mcp-queries";
import { ServerTools } from "./mcp-server-tools";

/** The outside MCP servers this account's chats may call. */
export function Servers() {
  const servers = useMcpServers(() => true);
  const remove = useRemoveServer();
  const tick = useTickServer();
  const share = useShareServer();
  const me = useMe();
  const deployment = useDeployment();
  const [editing, setEditing] = createSignal<McpOutsideServer>();
  const [open, setOpen] = createSignal(false);
  const [opened, setOpened] = createSignal(0);
  const [removing, setRemoving] = createSignal<McpOutsideServer>();
  const [listing, setListing] = createSignal<string>();
  const listed = () => servers.data?.find((s) => s.id === listing());
  // Another account's shared server is theirs to change.
  const mine = (server: McpOutsideServer) => [
    ...(isAdmin(me) && !deployment.data?.singleUser
      ? [
          {
            label: "Offer to Everyone",
            icon: <Icon of={UsersRound} />,
            checked: server.shared,
            toggle: true,
            onSelect: () =>
              void share.mutate({ id: server.id, on: !server.shared }).catch(() => {}),
          },
        ]
      : []),
    {
      label: "Tick for New Chats",
      icon: <Icon of={SquareCheck} />,
      checked: server.default,
      toggle: true,
      onSelect: () => void tick.mutate({ id: server.id, on: !server.default }).catch(() => {}),
    },
    { label: "Edit", icon: <Icon of={Pencil} />, divider: true, onSelect: () => edit(server) },
    { label: "Tools…", icon: <Icon of={Wrench} />, onSelect: () => setListing(server.id) },
    {
      label: "Remove",
      icon: <Icon of={Trash2} />,
      danger: true,
      divider: true,
      onSelect: () => setRemoving(server),
    },
  ];
  const edit = (server?: McpOutsideServer) => {
    setEditing(server);
    setOpened((n) => n + 1);
    setOpen(true);
  };
  return (
    <>
      <Group title="Servers">
        <Preview
          items={servers.data}
          empty="No Servers"
          action={
            <Button size="sm" variant="secondary" onClick={() => edit()}>
              New Server
            </Button>
          }
        >
          {(server) => (
            <RecordRow
              name={server.name}
              flags={[server.default && "New Chats", server.shared && "Everyone"]}
              meta={new URL(server.address).host}
              menu={server.mine ? mine(server) : undefined}
            />
          )}
        </Preview>
      </Group>
      {/* Each opening starts afresh; it stays mounted while closing. */}
      <Show when={opened()} keyed>
        {(_run) => <ServerForm server={editing()} open={open()} onDone={() => setOpen(false)} />}
      </Show>
      <Show when={listed()}>
        {(server) => (
          <ServerTools server={server()} open={!!listing()} onDone={() => setListing(undefined)} />
        )}
      </Show>
      <Confirm
        open={!!removing()}
        onOpenChange={(on) => !on && setRemoving(undefined)}
        title="Remove Server"
        action="Remove"
        danger
        onConfirm={() => remove.mutate(removing()!.id)}
      >
        Chats can no longer use {removing()?.name}.
      </Confirm>
    </>
  );
}

function ServerForm(props: { server?: McpOutsideServer; open: boolean; onDone: () => void }) {
  const save = useSaveServer();
  const [name, setName] = createSignal(untrack(() => props.server?.name ?? ""));
  const [address, setAddress] = createSignal(untrack(() => props.server?.address ?? ""));
  const [token, setToken] = createSignal("");
  const form = createUniqueId();
  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => !open && props.onDone()}
      title={props.server ? "Edit Server" : "New Server"}
      size="md"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onDone()}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={form}
            pending={save.isPending}
            disabled={!name().trim() || !address().trim()}
          >
            Save
          </Button>
        </DialogFooter>
      }
    >
      <form
        id={form}
        class="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save
            .mutate({
              id: props.server?.id,
              body: { name: name(), address: address(), ...(token() && { token: token() }) },
            })
            .then(
              () => props.onDone(),
              () => {},
            );
        }}
      >
        <TextField
          label="Name"
          placeholder="Home Assistant"
          maxLength={MAX_SERVER_NAME}
          value={name()}
          onChange={setName}
        />
        <TextField
          label="Address"
          placeholder="https://example.com/mcp"
          value={address()}
          onChange={setAddress}
        />
        <TextField
          label="Token"
          type="password"
          autocomplete="off"
          placeholder={props.server?.kept ? "Unchanged" : "Optional"}
          value={token()}
          onChange={setToken}
        />
      </form>
    </Modal>
  );
}
