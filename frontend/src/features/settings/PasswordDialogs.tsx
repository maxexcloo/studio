import { Button, PasswordInput, Stack } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "studio-web";
import type { StoreAdminAccount } from "studio-web/types";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { useLastWhileClosing } from "../../ui/useLastWhileClosing";

/** Set Password…'s dialog, open while `account` is set. */
export function SetPasswordDialog({
  account,
  onClose,
}: {
  account: StoreAdminAccount | null;
  onClose: () => void;
}) {
  const shown = useLastWhileClosing(account);
  return (
    <PhoneModal opened={!!account} onClose={onClose} title="Password">
      {shown && <SetPassword key={shown.id} account={shown} onClose={onClose} />}
    </PhoneModal>
  );
}

/** Set Password…: an account's new local password, for when they can't sign in. */
function SetPassword({ account, onClose }: { account: StoreAdminAccount; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      api.request("PATCH /api/admin/accounts/{id}", {
        body: { password },
        params: { id: String(account.id) },
      }),
    onSuccess: onClose,
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <Stack>
        <PasswordInput
          aria-label="Password"
          description="At least 8 characters. Their sessions stay signed in."
          autoComplete="new-password"
          data-autofocus
          value={password}
          error={save.error?.message}
          onChange={(event) => setPassword(event.currentTarget.value)}
        />
        <DialogFooter pending={save.isPending} onCancel={onClose}>
          <Button type="submit" disabled={!password || save.isPending}>
            Save
          </Button>
        </DialogFooter>
      </Stack>
    </form>
  );
}
