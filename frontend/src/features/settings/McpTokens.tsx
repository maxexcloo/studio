import { Button, Group, Menu, Stack, Text, TextInput } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, queries } from "studio-web";
import { type McpToken, mcpKeys, mcpQueries } from "studio-web/mcp";

import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { CopyButton } from "../../ui/CopyButton";
import { DataTable } from "../../ui/DataTable";
import { formatDateTime } from "../../ui/dates";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { PhoneModal } from "../../ui/PhoneModal";
import { ToolbarAction } from "../../ui/SectionToolbar";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { TableRecord } from "../../ui/TableRecord";
import { useSave } from "./useSave";

/**
 * A token as it is issued: shown once, in the dialog that issued it, hidden until Show. It never
 * enters a query or mutation cache.
 */
function NewToken({ endpoint, onClose }: { endpoint: string; onClose: () => void }) {
  const [label, setLabel] = useState("");
  const [token, setToken] = useState("");
  const [shown, setShown] = useState(false);
  const create = useMutation({
    meta: { inlineError: true },
    mutationFn: () => api.request("POST /api/plugins/mcp/tokens", { body: { label } }),
    onSuccess: (issued) => setToken(issued.token),
  });
  if (token)
    return (
      <Stack>
        <Text size="sm">Copy this token now. Studio won't show it again.</Text>
        <Group gap="xs" wrap="nowrap">
          <Text size="sm" ff="monospace" truncate flex={1} miw={0}>
            {shown ? token : "•".repeat(24)}
          </Text>
          <Button
            size="compact-sm"
            variant="default"
            leftSection={shown ? <icons.hide size={16} /> : <icons.show size={16} />}
            onClick={() => setShown(!shown)}
          >
            {shown ? "Hide" : "Show"}
          </Button>
          <CopyButton size="compact-sm" text={token} aria-label="Copy Token" />
          <CopyButton
            size="compact-sm"
            label="Copy URL"
            text={`${endpoint}/${token}`}
            aria-label="Copy URL with Token"
          />
        </Group>
        <Text size="xs" c="dimmed">
          Copy URL gives the endpoint with the token, for clients that take only a URL.
        </Text>
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </Stack>
    );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (label.trim()) create.mutate();
      }}
    >
      <Stack>
        <TextInput
          aria-label="Name"
          description="Name the client that uses it, such as Claude or a laptop."
          data-autofocus
          value={label}
          error={create.error?.message}
          onChange={(event) => setLabel(event.currentTarget.value)}
        />
        <DialogFooter pending={create.isPending} onCancel={onClose}>
          <Button type="submit" disabled={!label.trim() || create.isPending}>
            Create
          </Button>
        </DialogFooter>
      </Stack>
    </form>
  );
}

/** Settings › Account › MCP: the endpoint and the account's tokens, each sent as a bearer token. */
export function McpTokens() {
  const tokens = useQuery(mcpQueries.tokens());
  const publicUrl = useQuery(queries.deployment()).data?.publicUrl;
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<McpToken | null>(null);
  const revoke = useSave<McpToken[] | null, McpToken>({
    queryKey: mcpKeys.tokens,
    run: ({ id }) => api.request("DELETE /api/plugins/mcp/tokens/{id}", { params: { id } }),
    apply: (list, { id }) => list?.filter((token) => token.id !== id) ?? null,
  });
  const endpoint = publicUrl ? `${publicUrl.replace(/\/+$/, "")}/mcp` : "";
  return (
    <SettingGroup
      title="MCP"
      toolbar={
        <ToolbarAction
          label="New Token"
          icon={icons.add}
          variant="default"
          onClick={() => setCreating(true)}
        />
      }
    >
      <SettingRow
        label="Endpoint"
        description={
          <Text span size="xs" style={{ wordBreak: "break-all" }}>
            {endpoint}
          </Text>
        }
      >
        <CopyButton size="compact-sm" text={endpoint} aria-label="Copy Endpoint" />
      </SettingRow>
      <DataTable
        label="MCP Tokens"
        preview
        compact
        rows={tokens.data ?? []}
        rowKey={(token) => token.id}
        rowName={(token) => token.label}
        loading={tokens.isPending && "Loading MCP Tokens"}
        empty={<EmptyState inline>No tokens. Each carries your account's access.</EmptyState>}
        initialSort={{ key: "token", descending: false }}
        columns={[
          {
            key: "token",
            header: "Token",
            main: true,
            sortValue: (token) => token.label,
            cell: (token) => (
              <TableRecord
                name={token.label}
                detail={`Created ${formatDateTime(token.createdAt)}`}
              />
            ),
          },
        ]}
        rowActions={(token) => (
          <Menu.Item
            color="red"
            leftSection={<icons.delete size={16} />}
            onClick={() => setRevoking(token)}
          >
            Revoke
          </Menu.Item>
        )}
      />
      <PhoneModal opened={creating} onClose={() => setCreating(false)} title="New Token">
        {creating && <NewToken endpoint={endpoint} onClose={() => setCreating(false)} />}
      </PhoneModal>
      <ConfirmDialog
        opened={!!revoking}
        title="Revoke Token"
        action="Revoke"
        pending={revoke.isPending}
        onConfirm={() =>
          revoking && revoke.mutate(revoking, { onSuccess: () => setRevoking(null) })
        }
        onClose={() => setRevoking(null)}
      >
        MCP clients using {revoking?.label} lose access at once.
      </ConfirmDialog>
    </SettingGroup>
  );
}
