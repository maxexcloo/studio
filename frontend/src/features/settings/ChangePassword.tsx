import { Button, PasswordInput, Stack } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "studio-web";

import { DialogFooter } from "../../ui/ConfirmDialog";

/** Change Password: the account's current password, then its new one. */
export function ChangePassword({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const change = useMutation({
    meta: { inlineError: true },
    mutationFn: () => api.request("PUT /api/me/password", { body: { current, password } }),
    onSuccess: onClose,
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        change.mutate();
      }}
    >
      <Stack>
        <PasswordInput
          label="Current Password"
          autoComplete="current-password"
          data-autofocus
          value={current}
          onChange={(event) => setCurrent(event.currentTarget.value)}
        />
        <PasswordInput
          label="New Password"
          description="At least 8 characters."
          autoComplete="new-password"
          value={password}
          error={change.error?.message}
          onChange={(event) => setPassword(event.currentTarget.value)}
        />
        <DialogFooter pending={change.isPending} onCancel={onClose}>
          <Button type="submit" disabled={!current || !password || change.isPending}>
            Save
          </Button>
        </DialogFooter>
      </Stack>
    </form>
  );
}
