import { Button, PasswordInput, Stack, TextInput } from "@mantine/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, queries } from "studio-web";

/**
 * Local sign-in: a username and password, or on a new Studio the first administrator's, set up by
 * whoever opens it first.
 */
export function LocalSignIn({ setUp }: { setUp: boolean }) {
  const client = useQueryClient();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const signIn = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      api.request(setUp ? "POST /api/sign-in/set-up" : "POST /api/sign-in", {
        body: { password, username },
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: queries.me().queryKey }),
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        signIn.mutate();
      }}
    >
      <Stack>
        <TextInput
          label="Username"
          description={setUp ? "Letters, digits, dots, dashes or underscores." : undefined}
          autoComplete="username"
          autoCapitalize="none"
          data-autofocus
          value={username}
          onChange={(event) => setUsername(event.currentTarget.value)}
        />
        <PasswordInput
          label="Password"
          description={setUp ? "At least 8 characters." : undefined}
          autoComplete={setUp ? "new-password" : "current-password"}
          value={password}
          error={signIn.error?.message}
          onChange={(event) => setPassword(event.currentTarget.value)}
        />
        <Button type="submit" fullWidth disabled={!username || !password || signIn.isPending}>
          {setUp ? "Set Up Studio" : "Sign In"}
        </Button>
      </Stack>
    </form>
  );
}
