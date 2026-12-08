import { Button, Stack, Text, TextInput } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, queries, settingsKeys, settingsQueries } from "studio-web";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";

/**
 * A new Studio's first question, for an administrator: where Radiance runs, starting from the
 * address that answers, else the default. Studio saves an address only when Radiance answers
 * there, then restarts with it when it differs from the one Studio started with.
 */
export function ConnectRadiance() {
  const client = useQueryClient();
  const deployment = useQuery(queries.deployment()).data;
  const setting = useQuery({
    ...settingsQueries.configuration(),
    enabled: !!deployment?.connectRadiance,
  }).data?.find((s) => s.key === "radiance.url");
  const [url, setUrl] = useState<string>();
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: async (value: string) => {
      const list = await api.request("PUT /api/admin/settings/{key}", {
        params: { key: "radiance.url" },
        body: { value },
      });
      client.setQueryData(settingsKeys.configuration, list);
      if (list?.find((s) => s.key === "radiance.url")?.restart)
        await api.request("POST /api/admin/restart", {});
    },
    onSuccess: () => client.invalidateQueries({ queryKey: queries.deployment().queryKey }),
  });
  if (!deployment?.connectRadiance || !setting) return null;
  const value = url ?? (deployment.radianceUrl || String(setting.value ?? ""));
  return (
    <PhoneModal opened onClose={() => {}} withCloseButton={false} title="Connect to Radiance">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate(value.trim());
        }}
      >
        <Stack>
          <Text size="sm">
            Studio makes images, videos and text with Radiance. Where does it run?
          </Text>
          <TextInput
            aria-label="Radiance Address"
            data-autofocus
            value={value}
            error={save.error?.message}
            onChange={(event) => setUrl(event.currentTarget.value)}
          />
          <DialogFooter pending={save.isPending}>
            <Button type="submit" disabled={!value.trim() || save.isPending}>
              Connect
            </Button>
          </DialogFooter>
        </Stack>
      </form>
    </PhoneModal>
  );
}
