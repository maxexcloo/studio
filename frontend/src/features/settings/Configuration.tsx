import { Button, Stack, Switch, Text } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, settingsKeys, settingsQueries } from "studio-web";
import type { HttpapiAppSetting as Setting } from "studio-web/types";

import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { NumberSetting } from "../../ui/NumberSetting";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { EditSetting } from "./EditSetting";
import { useSave } from "./useSave";

type Value = Setting["value"];

const acronyms = new Set(["mcp", "url"]);
const title = (words: string[]) =>
  words
    .flatMap((part) => part.split("-"))
    .map((word) =>
      acronyms.has(word) ? word.toUpperCase() : word[0]!.toUpperCase() + word.slice(1),
    )
    .join(" ");

/** A setting's group (its plugin or block, Studio for top-level keys) and its label within it. */
export function names(key: string) {
  const parts = key.split(".");
  if (parts[0] === "plugins") return { group: title([parts[1]!]), label: title(parts.slice(2)) };
  if (parts.length === 1) return { group: "Studio", label: title(parts) };
  return { group: title([parts[0]!]), label: title(parts.slice(1)) };
}

/** A value as the row shows it. */
export function shown(setting: Setting) {
  const value = setting.value ?? setting.default;
  if (value === undefined || value === null) return "Not set";
  if (Array.isArray(value)) return value.length ? value.join(", ") : "None";
  if (typeof value === "boolean") return value ? "On" : "Off";
  return String(value);
}

/**
 * Settings › Configuration: Studio's settings, grouped A–Z by plugin or block with each plugin's
 * Enabled first. A value in studio.yaml shows locked; the rest save to Studio and apply once it
 * restarts, which the Restart row offers while any changed value waits for it.
 */
export function Configuration() {
  const query = useQuery(settingsQueries.configuration());
  const [editing, setEditing] = useState<Setting>();
  const [restarting, setRestarting] = useState(false);
  const save = useSave<Setting[], { key: string; value: Value }>({
    queryKey: settingsKeys.configuration,
    run: ({ key, value }) =>
      api
        .request("PUT /api/admin/settings/{key}", { params: { key }, body: { value } })
        .then((list) => list ?? []),
    apply: (list, { key, value }) =>
      list.map((s) => (s.key === key ? { ...s, value, source: "app", restart: true } : s)),
  });
  const restart = useMutation({
    mutationFn: () => api.request("POST /api/admin/restart", {}),
    onSuccess: () => setRestarting(false),
  });
  const list = query.data;
  if (!list)
    return query.error ? (
      <LoadFailed error={query.error}>Couldn't load Configuration.</LoadFailed>
    ) : (
      <LoadingState fill label="Loading Configuration" />
    );
  const groups = Map.groupBy(list, (s) => names(s.key).group);
  const order = (s: Setting) => (s.key.endsWith(".enabled") ? "" : names(s.key).label);
  const control = (s: Setting, label: string) => {
    if (s.source === "file")
      return (
        <Text size="sm" style={{ wordBreak: "break-all" }}>
          {shown(s)}
        </Text>
      );
    if (s.kind === "switch")
      return (
        <Switch
          aria-label={label}
          checked={s.value === true}
          onChange={(event) => save.mutate({ key: s.key, value: event.currentTarget.checked })}
        />
      );
    if (s.kind === "number")
      return (
        <NumberSetting
          key={String(s.value)}
          label={label}
          value={Number(s.value ?? s.default ?? 0)}
          min={0}
          max={1_000_000}
          onSave={(value) => save.mutate({ key: s.key, value })}
        />
      );
    return (
      <>
        <Text
          size="sm"
          c={s.value === undefined ? "dimmed" : undefined}
          style={{ wordBreak: "break-all" }}
        >
          {shown(s)}
        </Text>
        <Button
          variant="default"
          size="compact-sm"
          aria-label={`Edit ${label}`}
          onClick={() => setEditing(s)}
        >
          Edit
        </Button>
      </>
    );
  };
  return (
    <Stack gap="lg">
      {list.some((s) => s.restart) && (
        <SettingGroup>
          <SettingRow
            label="Restart Studio"
            description="Changed settings apply once Studio restarts."
          >
            <Button variant="default" size="compact-sm" onClick={() => setRestarting(true)}>
              Restart
            </Button>
          </SettingRow>
        </SettingGroup>
      )}
      {[...groups.keys()]
        .toSorted((a, b) => a.localeCompare(b))
        .map((group) => (
          <SettingGroup key={group} title={group}>
            {groups
              .get(group)!
              .toSorted((a, b) => order(a).localeCompare(order(b)))
              .map((s) => {
                const { label } = names(s.key);
                return (
                  <SettingRow
                    key={s.key}
                    label={label}
                    description={
                      s.source === "file"
                        ? `${s.description} Set in studio.yaml.`
                        : s.restart
                          ? `${s.description} Applies once Studio restarts.`
                          : s.description
                    }
                  >
                    {control(s, label)}
                  </SettingRow>
                );
              })}
          </SettingGroup>
        ))}
      {editing && (
        <EditSetting
          setting={editing}
          label={names(editing.key).label}
          onClose={() => setEditing(undefined)}
        />
      )}
      <ConfirmDialog
        opened={restarting}
        title="Restart Studio"
        action="Restart"
        pending={restart.isPending}
        error={restart.error?.message}
        onConfirm={() => restart.mutate()}
        onClose={() => setRestarting(false)}
      >
        Studio stops for a few seconds and starts again with the changed settings. Unfinished work
        carries on once it is back.
      </ConfirmDialog>
    </Stack>
  );
}
