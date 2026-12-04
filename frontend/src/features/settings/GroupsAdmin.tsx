import {
  Alert,
  Anchor,
  Badge,
  Button,
  Checkbox,
  FocusTrap,
  Group,
  Menu,
  MultiSelect,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { useForm } from "@mantine/form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";

import { plural } from "../../../../shared/plural";
import { isCloudProfile } from "../../../../shared/profiles";
import { api, post } from "../../api";
import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { DataTable } from "../../ui/DataTable";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { NameWithFlags } from "../../ui/NameWithFlags";
import { PhoneModal } from "../../ui/PhoneModal";
import { SectionHeader, SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useLastWhileClosing } from "../../ui/useLastWhileClosing";
import { useListFilters } from "../../ui/useListFilters";
import { useGenerationActions } from "../generation/GenerationProvider";
import { profileName } from "../generation/payload";
import {
  type AccessGroup,
  type Administration,
  accountAdminQuery,
  useAdministration,
} from "./accounts";

const featureLabels: Record<string, { label: string; description: string }> = {
  characters: {
    label: "People",
    description: "Save people and use them in Library and Composer",
  },
  cloudModels: { label: "Cloud Models", description: "Every cloud-provider model" },
  dream: { label: "Dream", description: "The Dream deck of drawn ideas" },
  loras: { label: "LoRAs", description: "Style and subject adapters for compatible models" },
  promptAssistant: {
    label: "Prompt Assistant",
    description: "Improve, Suggestions, prompt ideas and other written help",
  },
  uncensoredModels: {
    label: "Uncensored",
    description: "Models marked uncensored, and uncensored templates and Dream themes",
  },
};
const features = Object.entries(featureLabels);
/** A group ID from its name, in the form the server takes (backend/account/account-policy.ts validAccountKey). */
const groupId = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 128)
    .replace(/-+$/, "");
function GroupEditor({
  initial,
  admin,
  saved,
  onCancel,
}: {
  initial?: AccessGroup;
  admin: Administration;
  saved: (group: AccessGroup) => void;
  onCancel: () => void;
}) {
  const { profiles } = useGenerationActions();
  const [idTyped, setIdTyped] = useState(false);
  const form = useForm<AccessGroup>({
    initialValues: initial || {
      id: "",
      name: "",
      allModels: false,
      generationProfiles: [],
      // As the server reads a group without them (backend/account/account-policy.ts).
      features: { characters: true, dream: true, promptAssistant: true },
    },
  });
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: () => post<{ profile: AccessGroup }>("/api/accounts/profiles", form.values),
    onSuccess: (result) => {
      form.setValues(result.profile);
      saved(result.profile);
    },
  });
  const ids = [...new Set([...admin.availableProfiles, ...form.values.generationProfiles])].filter(
    (id) => {
      const profile = profiles.find((profile) => profile.id === id);
      return !isCloudProfile({ id, family: profile?.family, provider: profile?.provider });
    },
  );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <Stack>
        {/* A new group's ID follows its name until typed in; it is fixed once the group exists. */}
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <TextInput
            label="Group ID"
            required
            readOnly={Boolean(initial)}
            {...form.getInputProps("id")}
            onChange={(event) => {
              setIdTyped(event.currentTarget.value !== "");
              form.setFieldValue("id", event.currentTarget.value);
            }}
          />
          <TextInput
            label="Group Name"
            required
            {...form.getInputProps("name")}
            onChange={(event) => {
              const name = event.currentTarget.value;
              form.setFieldValue("name", name);
              if (!initial && !idTyped) form.setFieldValue("id", groupId(name));
            }}
          />
        </SimpleGrid>
        <Text size="sm" fw={500}>
          Model Access
        </Text>
        <Checkbox
          label="All Local Models"
          {...form.getInputProps("allModels", { type: "checkbox" })}
        />
        {!form.values.allModels && (
          <MultiSelect
            label="Local Models"
            searchable
            data={ids.map((id) => ({
              value: id,
              label: profileName(profiles.find((profile) => profile.id === id) || { label: id }),
            }))}
            {...form.getInputProps("generationProfiles")}
          />
        )}
        <Text size="sm" fw={500}>
          Permissions
        </Text>
        <SimpleGrid cols={{ base: 1, sm: 2, md: 3 }}>
          {Object.entries(featureLabels).map(([feature, { label, description }]) => (
            <Checkbox
              key={feature}
              label={label}
              description={description}
              {...form.getInputProps(`features.${feature}`, { type: "checkbox" })}
            />
          ))}
        </SimpleGrid>
        {save.error && <Alert color="red">{save.error.message}</Alert>}
        <DialogFooter pending={save.isPending} onCancel={onCancel}>
          <Button type="submit" disabled={save.isPending}>
            {initial ? "Save" : "Create"}
          </Button>
        </DialogFooter>
      </Stack>
    </form>
  );
}
export function GroupsAdmin({ heading }: { heading: ReactNode }) {
  const client = useQueryClient();
  const { admin, refresh } = useAdministration();
  const policy = useMutation({
    mutationFn: (accessProfileId: string) =>
      post("/api/accounts/default-profile", { accessProfileId }),
    onMutate: (accessProfileId) => {
      void client.cancelQueries({ queryKey: accountAdminQuery.queryKey });
      client.setQueryData<Administration>(
        accountAdminQuery.queryKey,
        (data) => data && { ...data, defaultAccessProfileId: accessProfileId },
      );
    },
    onSettled: refresh,
  });
  const [editing, setEditing] = useState<AccessGroup | "new" | null>(null);
  const [deleting, setDeleting] = useState<AccessGroup | null>(null);
  const edited = useLastWhileClosing(editing);
  const remove = useMutation({
    mutationFn: (group: AccessGroup) =>
      api(`/api/accounts/profiles/${encodeURIComponent(group.id)}`, { method: "DELETE" }),
    onSuccess: () => setDeleting(null),
    onSettled: refresh,
  });
  const [query, setQuery] = useState("");
  const permissions = (group: AccessGroup) =>
    features.filter(([feature]) => group.features[feature]);
  const { rows, toolbar } = useListFilters(admin.data?.accessProfiles ?? [], {
    Permissions: (group) => {
      const granted = permissions(group);
      return granted.length ? granted.map(([, { label }]) => label) : "None";
    },
  });
  if (admin.isPending) return <LoadingState label="Loading Groups" fill />;
  if (admin.error) return <Alert color="red">{admin.error.message}</Alert>;
  const data = admin.data;
  const users = (group: AccessGroup) =>
    data.accounts.filter((account) => account.accessProfileId === group.id).length;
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
            sortValue: (group) => group.name,
            cell: (group) => (
              <>
                <NameWithFlags
                  name={
                    <Anchor
                      component="button"
                      type="button"
                      size="sm"
                      fw={500}
                      ta="start"
                      aria-label={`Edit ${group.name}`}
                      onClick={() => setEditing(group)}
                    >
                      {group.name}
                    </Anchor>
                  }
                  flags={
                    group.id === data.defaultAccessProfileId && <Badge color="gray">Default</Badge>
                  }
                />
                <Text size="xs" c="dimmed">
                  {group.allModels
                    ? "All local models"
                    : `${group.generationProfiles.length} local ${group.generationProfiles.length === 1 ? "model" : "models"}`}{" "}
                  · {plural(users(group), "user")}
                </Text>
              </>
            ),
          },
          {
            key: "permissions",
            header: "Permissions",
            hideOnPhone: true,
            cell: (group) => {
              const granted = permissions(group);
              return granted.length ? (
                <Group gap={4}>
                  {granted.map(([feature, { label }]) => (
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
            <Menu.Item leftSection={<icons.edit size={16} />} onClick={() => setEditing(group)}>
              Edit
            </Menu.Item>
            <Menu.Divider />
            {/* The server refuses too: a group in use or the default stays. */}
            <Menu.Item
              color="red"
              leftSection={<icons.delete size={16} />}
              disabled={users(group) > 0 || group.id === data.defaultAccessProfileId}
              onClick={() => setDeleting(group)}
            >
              Delete
            </Menu.Item>
          </>
        )}
      />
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
      <SettingGroup title="New Accounts">
        <SettingRow
          wide
          label="Default Group"
          description="New accounts, including first single sign-on and chat gateway accounts, start in this group."
        >
          <Select
            aria-label="Default Group"
            data={data.accessProfiles.map((group) => ({ value: group.id, label: group.name }))}
            value={data.defaultAccessProfileId}
            allowDeselect={false}
            onChange={(value) => value && policy.mutate(value)}
          />
        </SettingRow>
      </SettingGroup>
      <PhoneModal
        opened={!!editing}
        onClose={() => setEditing(null)}
        title={edited === "new" ? "New Group" : "Edit Group"}
      >
        <FocusTrap.InitialFocus />
        {edited && (
          <GroupEditor
            key={edited === "new" ? "new" : edited.id}
            initial={edited === "new" ? undefined : edited}
            admin={data}
            onCancel={() => setEditing(null)}
            saved={(group) => {
              client.setQueryData<Administration>(accountAdminQuery.queryKey, (previous) =>
                previous
                  ? {
                      ...previous,
                      accessProfiles: [
                        ...previous.accessProfiles.filter((value) => value.id !== group.id),
                        group,
                      ],
                    }
                  : previous,
              );
              setEditing(null);
              refresh();
            }}
          />
        )}
      </PhoneModal>
    </Stack>
  );
}
