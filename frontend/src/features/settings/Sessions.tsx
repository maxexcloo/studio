import { Badge, Menu } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, settingsKeys, settingsQueries } from "studio-web";
import type { StoreSessionDevice } from "studio-web/types";

import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { DataTable } from "../../ui/DataTable";
import { formatDate, formatDateTime } from "../../ui/dates";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { ToolbarAction } from "../../ui/SectionToolbar";
import { SettingGroup } from "../../ui/SettingRows";
import { TableRecord } from "../../ui/TableRecord";
import { useSave } from "./useSave";

type Session = StoreSessionDevice;

/** Settings › Account › Sessions: where the account is signed in, newest first. */
export function Sessions() {
  const sessions = useQuery(settingsQueries.sessions());
  const [ending, setEnding] = useState<Session | null>(null);
  // How many other sessions Sign Out Others ends, 0 while it is closed.
  const [endingOthers, setEndingOthers] = useState(0);
  const signOut = useSave<Session[] | null, Session>({
    queryKey: settingsKeys.sessions,
    run: ({ id }) => api.request("DELETE /api/sessions/{id}", { params: { id } }),
    apply: (list, { id }) => list?.filter((session) => session.id !== id) ?? null,
  });
  const signOutOthers = useSave<Session[] | null, void>({
    queryKey: settingsKeys.sessions,
    run: () => api.request("DELETE /api/sessions"),
    apply: (list) => list?.filter((session) => session.current) ?? null,
  });
  const rows = [...(sessions.data ?? [])].sort((a, b) => b.createdAt - a.createdAt);
  const others = rows.filter((session) => !session.current).length;
  return (
    <SettingGroup
      title="Sessions"
      toolbar={
        others > 0 && (
          <ToolbarAction
            label="Sign Out Others"
            icon={icons.signOut}
            variant="default"
            onClick={() => setEndingOthers(others)}
          />
        )
      }
    >
      <DataTable
        label="Sessions"
        preview
        compact
        rows={rows}
        rowKey={(session) => session.id}
        rowName={(session) => `Signed In ${formatDateTime(session.createdAt)}`}
        loading={sessions.isPending && "Loading Sessions"}
        empty={<EmptyState inline>No sessions.</EmptyState>}
        columns={[
          {
            key: "session",
            header: "Session",
            main: true,
            cell: (session) => (
              <TableRecord
                name={`Signed In ${formatDateTime(session.createdAt)}`}
                flags={session.current && <Badge color="gray">This Session</Badge>}
                // Studio sends a session's expiry in seconds.
                detail={`Expires ${formatDate(session.expiresAt * 1000)}`}
              />
            ),
          },
        ]}
        rowActions={(session) =>
          session.current ? null : (
            <Menu.Item
              color="red"
              leftSection={<icons.signOut size={16} />}
              onClick={() => setEnding(session)}
            >
              Sign Out
            </Menu.Item>
          )
        }
      />
      <ConfirmDialog
        opened={!!ending}
        title="Sign Out Session"
        action="Sign Out"
        pending={signOut.isPending}
        onConfirm={() => ending && signOut.mutate(ending, { onSuccess: () => setEnding(null) })}
        onClose={() => setEnding(null)}
      >
        That device signs in again to use Studio.
      </ConfirmDialog>
      <ConfirmDialog
        opened={endingOthers > 0}
        title="Sign Out Others"
        action="Sign Out"
        pending={signOutOthers.isPending}
        onConfirm={() => signOutOthers.mutate(undefined, { onSuccess: () => setEndingOthers(0) })}
        onClose={() => setEndingOthers(0)}
      >
        {`The other ${endingOthers} ${endingOthers === 1 ? "device signs" : "devices sign"} in again to use Studio.`}
      </ConfirmDialog>
    </SettingGroup>
  );
}
