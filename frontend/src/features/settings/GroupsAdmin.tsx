import { Badge, Group, Menu, Select, Stack, Text } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { api, keys, queries } from "studio-web";
import type { StoreAdminState, StoreGroup } from "studio-web/types";

import { iconSizes } from "../../theme";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { DataTable } from "../../ui/DataTable";
import { icons } from "../../ui/icons";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { PhoneModal } from "../../ui/PhoneModal";
import { plural } from "../../ui/plural";
import { SectionHeader, SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { TableRecord } from "../../ui/TableRecord";
import { useLastWhileClosing } from "../../ui/useLastWhileClosing";
import { useListFilters } from "../../ui/useListFilters";
import { GroupEditor, groupFeatures } from "./GroupEditor";
import { ModelPolicy } from "./ModelPolicy";
import { useSave } from "./useSave";

const permissions = (group: StoreGroup) =>
  groupFeatures.filter(([feature]) => group.features?.[feature]);

/**
 * Settings › Groups: what each access group may use, the group new accounts join and which models
 * are uncensored. Access events refresh the administration state.
 */
export function GroupsAdmin({ heading }: { heading: ReactNode }) {
  const admin = useQuery(queries.admin());
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<StoreGroup | "new" | null>(null);
  const [deleting, setDeleting] = useState<StoreGroup | null>(null);
  const edited = useLastWhileClosing(editing);
  const remove = useMutation({
    mutationFn: (group: StoreGroup) =>
      api.request("DELETE /api/admin/groups/{group}", { params: { group: group.id } }),
    onSuccess: () => setDeleting(null),
  });
  const defaultGroup = useSave<StoreAdminState, string>({
    queryKey: keys.admin,
    run: async (groupId) => {
      await api.request("PUT /api/admin/default-group", { body: { groupId } });
    },
    apply: (data, defaultGroup) => ({ ...data, defaultGroup }),
  });
  const { rows, toolbar } = useListFilters(admin.data?.groups ?? [], {
    Permissions: (group) => {
      const granted = permissions(group);
      return granted.length ? granted.map(([, label]) => label) : "None";
    },
  });
  const data = admin.data;
  if (!data)
    return admin.error ? (
      <LoadFailed error={admin.error}>Couldn't load Groups.</LoadFailed>
    ) : (
      <LoadingState fill label="Loading Groups" />
    );
  const members = (group: StoreGroup) =>
    (data.accounts ?? []).filter((account) => account.groupId === group.id).length;
  const groups = data.groups ?? [];
  return (
    <Stack gap="md">
      <SectionHeader heading={heading}>
        <SectionToolbar
          label="Groups"
          query={query}
          onQueryChange={setQuery}
          {...toolbar}
          actions={
            <ToolbarAction label="New Group" icon={icons.add} onClick={() => setEditing("new")} />
          }
        />
      </SectionHeader>
      <DataTable
        label="Access Groups"
        rows={rows}
        query={query}
        searchText={(group) => [group.name]}
        rowKey={(group) => group.id}
        rowName={(group) => group.name}
        initialSort={{ key: "group", descending: false }}
        empty="No groups."
        columns={[
          {
            key: "group",
            header: "Name",
            main: true,
            sortValue: (group) => group.name,
            cell: (group) => (
              <TableRecord
                name={group.name}
                onOpen={() => setEditing(group)}
                openLabel={`Edit ${group.name}`}
                flags={group.id === data.defaultGroup && <Badge color="gray">Default</Badge>}
                detail={`${
                  group.allModels
                    ? "All local models"
                    : plural(group.models?.length ?? 0, "local model")
                } · ${plural(members(group), "user")}`}
              />
            ),
          },
          {
            key: "permissions",
            header: "Permissions",
            hideOnPhone: true,
            cell: (group) => {
              const granted = permissions(group);
              return granted.length ? (
                <Group gap="2xs">
                  {granted.map(([feature, label]) => (
                    <Badge key={feature} miw="max-content" color="gray">
                      {label}
                    </Badge>
                  ))}
                </Group>
              ) : (
                <Text size="sm" c="dimmed">
                  None
                </Text>
              );
            },
          },
        ]}
        rowActions={(group) => (
          <>
            <Menu.Item
              leftSection={<icons.edit size={iconSizes.md} />}
              onClick={() => setEditing(group)}
            >
              Edit
            </Menu.Item>
            <Menu.Divider />
            {/* Studio refuses too: a group in use or the default stays. */}
            <Menu.Item
              color="red"
              leftSection={<icons.delete size={iconSizes.md} />}
              disabled={members(group) > 0 || group.id === data.defaultGroup}
              onClick={() => setDeleting(group)}
            >
              Delete
            </Menu.Item>
          </>
        )}
      />
      <SettingGroup title="New Accounts">
        <SettingRow
          wide
          label="Default Group"
          description="New accounts, including first single sign-on accounts, start in this group."
        >
          <Select
            aria-label="Default Group"
            data={groups.map((group) => ({ value: group.id, label: group.name }))}
            value={data.defaultGroup}
            allowDeselect={false}
            onChange={(value) => value && defaultGroup.mutate(value)}
          />
        </SettingRow>
      </SettingGroup>
      <ModelPolicy />
      <ConfirmDialog
        opened={!!deleting}
        title="Delete Group"
        action="Delete"
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting)}
        onClose={() => setDeleting(null)}
      >
        Delete {deleting?.name}? Only a group nobody belongs to that isn't the default can go.
      </ConfirmDialog>
      <PhoneModal
        opened={!!editing}
        onClose={() => setEditing(null)}
        title={edited === "new" ? "New Group" : "Edit Group"}
      >
        {edited && (
          <GroupEditor
            key={edited === "new" ? "new" : edited.id}
            group={edited === "new" ? undefined : edited}
            onClose={() => setEditing(null)}
          />
        )}
      </PhoneModal>
    </Stack>
  );
}
