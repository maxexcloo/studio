import { Menu } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, queries } from "studio-web";
import { type AgentFile, type LibraryFleetModel, libraryQueries } from "studio-web/library";

import { iconSizes } from "../../theme";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { useIsAdmin } from "../auth/AccountGate";
import { type FleetEdit, FleetModelDialog } from "./FleetModelDialog";

type Action = "load" | "park" | "unload" | "pin" | "unpin";

/**
 * Radiance's own controls for a model, through its admin API, and the edits studio-agent makes to
 * its fleet file. `menu` gives a Library › Models row's items, `fileMenu` a model file's Add to
 * Radiance…, and `dialogs` the dialogs they open. Administrators only; the fleet items show only
 * where Studio has studio-agent and the agent has Radiance's fleet file.
 */
export function useRadianceActions() {
  const admin = useIsAdmin();
  const agent = useQuery({ ...queries.deployment(), enabled: admin }).data?.agent === true;
  const fleet = useQuery({ ...libraryQueries.fleet(), enabled: admin && agent, retry: false });
  const [editing, setEditing] = useState<FleetEdit>();
  const [removing, setRemoving] = useState<LibraryFleetModel>();
  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: Action }) =>
      api.request("POST /api/plugins/library/radiance/models/{name}/{action}", {
        params: { action, name: id },
      }),
  });
  const remove = useMutation({
    mutationFn: (entry: LibraryFleetModel) =>
      api.request("DELETE /api/plugins/library/fleet/models/{name}", {
        params: { name: entry.name },
        query: { version: fleet.data?.version },
      }),
    onSuccess: () => setRemoving(undefined),
  });
  const entryOf = (id: string) => fleet.data?.models?.find((entry) => entry.name === id);
  const item = (id: string, action: Action, label: string, Icon: typeof icons.pin) => (
    <Menu.Item
      key={action}
      leftSection={<Icon size={iconSizes.md} />}
      disabled={act.isPending}
      onClick={() => act.mutate({ action, id })}
    >
      {label}
    </Menu.Item>
  );

  const menu = (id: string) => {
    if (!admin) return null;
    const entry = entryOf(id);
    const version = fleet.data?.version;
    return (
      <>
        {item(id, "load", "Load", icons.resume)}
        {item(id, "park", "Park", icons.pause)}
        {item(id, "unload", "Unload", icons.stop)}
        {entry?.pin ? item(id, "unpin", "Unpin", icons.pin) : item(id, "pin", "Pin", icons.pin)}
        {entry && version && !entry.pool?.length && (
          <Menu.Item
            leftSection={<icons.edit size={iconSizes.md} />}
            onClick={() => setEditing({ entry, version })}
          >
            Edit Radiance…
          </Menu.Item>
        )}
        {entry && (
          <Menu.Item
            color="red"
            leftSection={<icons.delete size={iconSizes.md} />}
            onClick={() => setRemoving(entry)}
          >
            Remove from Radiance
          </Menu.Item>
        )}
      </>
    );
  };

  /** A model file not yet in the fleet file can be added to it. */
  const fileMenu = (file: Pick<AgentFile, "directory" | "name" | "path">) => {
    const version = fleet.data?.version;
    const listed = fleet.data?.models?.some((entry) => entry.model === file.path);
    if (!admin || file.directory !== "models" || !version || listed) return null;
    return (
      <Menu.Item
        leftSection={<icons.add size={iconSizes.md} />}
        onClick={() => setEditing({ file, version })}
      >
        Add to Radiance…
      </Menu.Item>
    );
  };

  const dialogs = (
    <>
      <FleetModelDialog edit={editing} onClose={() => setEditing(undefined)} />
      <ConfirmDialog
        opened={!!removing}
        title="Remove from Radiance"
        action="Remove"
        pending={remove.isPending}
        onConfirm={() => removing && remove.mutate(removing)}
        onClose={() => setRemoving(undefined)}
      >
        Radiance stops serving {removing?.name}; its file stays in Library › Files.
      </ConfirmDialog>
    </>
  );
  return { dialogs, fileMenu, menu };
}
