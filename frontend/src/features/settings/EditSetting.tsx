import { Button, Stack, TagsInput, TextInput } from "@mantine/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, settingsKeys } from "studio-web";
import type { HttpapiAppSetting as Setting } from "studio-web/types";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";

/**
 * Edit for a text or list setting, titled by the setting: Save stores the value, and Use Default
 * clears a stored one, leaving the setting to its default.
 */
export function EditSetting({
  setting,
  label,
  onClose,
}: {
  setting: Setting;
  label: string;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const list = setting.kind === "list";
  const [text, setText] = useState(typeof setting.value === "string" ? setting.value : "");
  const [items, setItems] = useState<string[]>(
    Array.isArray(setting.value) ? setting.value.map(String) : [],
  );
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: (value: Setting["value"]) =>
      api.request("PUT /api/admin/settings/{key}", {
        params: { key: setting.key },
        body: { value },
      }),
    onSuccess: (saved) => {
      client.setQueryData(settingsKeys.configuration, saved);
      onClose();
    },
  });
  const value = list ? items : text.trim() || null;
  return (
    <PhoneModal opened onClose={onClose} title={label}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate(value);
        }}
      >
        <Stack>
          {list ? (
            <TagsInput
              aria-label={label}
              description={`${setting.description} Add each and press Enter.`}
              data-autofocus
              value={items}
              error={save.error?.message}
              onChange={setItems}
            />
          ) : (
            <TextInput
              aria-label={label}
              description={setting.description}
              data-autofocus
              value={text}
              error={save.error?.message}
              onChange={(event) => setText(event.currentTarget.value)}
            />
          )}
          <DialogFooter
            pending={save.isPending}
            onCancel={onClose}
            leading={
              setting.source === "app" && (
                <Button
                  variant="default"
                  disabled={save.isPending}
                  onClick={() => save.mutate(null)}
                >
                  Use Default
                </Button>
              )
            }
          >
            <Button type="submit" disabled={save.isPending}>
              Save
            </Button>
          </DialogFooter>
        </Stack>
      </form>
    </PhoneModal>
  );
}
