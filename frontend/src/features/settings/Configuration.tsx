import { Button, Stack } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, settingsKeys, settingsQueries } from "studio-web";
import type { HttpapiAppSetting as Setting } from "studio-web/types";

import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { ofKind, useProfiles } from "../generation/composer/models";
import { EditSetting } from "./EditSetting";
import { modelSource, useSettingChoices } from "./settingChoices";
import { SettingControl } from "./SettingControl";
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

/**
 * Settings › Configuration: Studio's settings, grouped A–Z by plugin or block with each plugin's
 * Enabled first, each with the control its kind and choices call for. A value in studio.yaml
 * shows locked; the rest save to Studio and apply once it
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
  const choices = useSettingChoices(list ?? []);
  const { profiles } = useProfiles();
  // Single image and video model settings pick as the composer does.
  const profilesFor = (s: Setting) => {
    const source = s.options?.startsWith("models:") ? modelSource(s.options) : undefined;
    if (s.kind !== "text" || (source?.kind !== "image" && source?.kind !== "video")) return;
    return ofKind(profiles, source.kind).filter((p) => (p.cloud ? source.cloud : source.local));
  };
  if (!list)
    return query.error ? (
      <LoadFailed error={query.error}>Couldn't load Configuration.</LoadFailed>
    ) : (
      <LoadingState fill label="Loading Configuration" />
    );
  const groups = Map.groupBy(list, (s) => names(s.key).group);
  const order = (s: Setting) => (s.key.endsWith(".enabled") ? "" : names(s.key).label);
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
                    wide={choices.has(s.key)}
                    label={label}
                    description={
                      s.source === "file"
                        ? `${s.description} Set in studio.yaml.`
                        : s.restart
                          ? `${s.description} Applies once Studio restarts.`
                          : s.description
                    }
                  >
                    <SettingControl
                      setting={s}
                      label={label}
                      choices={choices.get(s.key)}
                      profiles={profilesFor(s)}
                      onSave={(value) => save.mutate({ key: s.key, value })}
                      onEdit={() => setEditing(s)}
                    />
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
