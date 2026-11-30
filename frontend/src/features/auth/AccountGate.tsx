import {
  Alert,
  Button,
  Center,
  Container,
  Divider,
  Paper,
  PasswordInput,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { useNavigate } from "react-router";

import { api, post } from "../../api";
import type { Account } from "../../types";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { StudioLogo } from "../../ui/StudioLogo";
import type { McpTokenStatus } from "../settings/PersonalMcpToken";

interface AccountStatus {
  mode: string;
  signedIn: boolean;
  needsRecoveryAdmin?: boolean;
  account?: Pick<Account, "id" | "role" | "features" | "username"> | null;
  oidc?: { label: string };
  /** The chat site (STUDIO_CHAT_URL) the navigation links to, if the deployment names one. */
  chatUrl?: string;
  redlibEmbedUrl?: string;
  redlibMultiUrl?: string;
  redlibUrl?: string;
}
export const accountQuery = queryOptions({
  queryKey: ["account"],
  queryFn: () => api<AccountStatus>("/api/accounts/status"),
});
export function useAccount() {
  return useQuery(accountQuery);
}
/** Unknown until the account status loads, so admin-only UI never flashes in. */
export function useIsAdmin() {
  const { data } = useAccount();
  return !!data && (data.mode !== "multi-user" || data.account?.role === "administrator");
}
/** A group feature, on unless the account's features turn it off; single-user mode has them all. */
export function useGroupFeature(
  feature: "characters" | "cloudModels" | "dream" | "promptAssistant",
) {
  return useAccount().data?.account?.features?.[feature] !== false;
}
export const ownAccountQuery = queryOptions({
  queryKey: ["own-account"],
  queryFn: () => api<{ account: Account; mcp?: McpTokenStatus }>("/api/accounts/me"),
});
// Remember the page in this tab through the sign-in redirect.
const oidcAttempt = "studio-oidc-attempt";
const oidcStart = "/api/accounts/oidc/start";

function rememberSignInDestination() {
  if (sessionStorage.getItem(oidcAttempt)) return;
  const destination = new URL(window.location.href);
  destination.searchParams.delete("password");
  destination.searchParams.delete("sign-in");
  sessionStorage.setItem(oidcAttempt, destination.pathname + destination.search + destination.hash);
}

export function AccountGate({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const status = useAccount();
  const [username, setUsername] = useState(""),
    [password, setPassword] = useState("");
  const [query] = useState(() => new URLSearchParams(window.location.search));
  const [requestedPath, setRequestedPath] = useState(() => sessionStorage.getItem(oidcAttempt));
  const [outcome] = useState(
    () =>
      ({
        refused: "This account is disabled or was deleted. Ask an administrator.",
        failed: "Single sign-on did not complete. Try again.",
        unavailable: "Single sign-on is unavailable right now.",
        "signed-out": "Signed out.",
      })[query.get("sign-in") || ("" as "refused")] ||
      (requestedPath ? "Single sign-on did not sign you in." : undefined),
  );
  useEffect(() => {
    const signOut = () => {
      client.clear();
      void status.refetch();
    };
    window.addEventListener("studio:signed-out", signOut);
    return () => window.removeEventListener("studio:signed-out", signOut);
  }, [client]);
  const multi = status.data?.mode === "multi-user",
    bootstrap = !!status.data?.needsRecoveryAdmin;
  // Signed out with single sign-on set up goes straight to it, unless it just failed, the account
  // signed out or ?password=1 asks for the form (the recovery administrator and local accounts).
  const toOidc =
    multi &&
    status.data?.signedIn === false &&
    !!status.data.oidc &&
    !bootstrap &&
    !outcome &&
    !query.has("password");
  const restoring = Boolean(status.data?.signedIn && requestedPath !== null);
  useEffect(() => {
    if (restoring) {
      sessionStorage.removeItem(oidcAttempt);
      if (requestedPath?.startsWith("/")) {
        const destination = URL.canParse(requestedPath, window.location.origin)
          ? new URL(requestedPath, window.location.origin)
          : undefined;
        if (destination?.origin === window.location.origin)
          void navigate(destination.pathname + destination.search + destination.hash, {
            replace: true,
          });
      }
      setRequestedPath(null);
    }
    if (!toOidc) return;
    rememberSignInDestination();
    window.location.replace(oidcStart);
  }, [navigate, requestedPath, restoring, toOidc]);
  const signIn = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      post(bootstrap ? "/api/accounts/bootstrap" : "/api/accounts/sign-in", {
        username,
        password,
      }),
    onSuccess: async () => {
      setPassword("");
      client.clear();
      await status.refetch();
    },
  });
  if (status.isPending || toOidc || restoring)
    return (
      <Center h="100dvh">
        <LoadingState fill label="Loading Studio" />
      </Center>
    );
  if (status.error)
    return (
      <Container py="xl">
        <Alert color="red" title="Can't Reach Studio">
          <Stack gap="sm" align="flex-start">
            {status.error.message}
            <Button onClick={() => void status.refetch()}>Retry</Button>
          </Stack>
        </Alert>
      </Container>
    );
  // Single-user Studio answers only the computer it runs on, which needs no sign-in.
  if (!multi || status.data?.signedIn) return children;
  return (
    <Stack mih="100dvh" justify="center" py="xl" px="md">
      <Container size={420} w="100%" px={0}>
        <Stack gap="xl">
          <Stack gap="xs" align="center">
            <StudioLogo order={1} />
            <Text c="dimmed" ta="center">
              Your creative workspace.
            </Text>
          </Stack>
          <Paper withBorder shadow="md" p="xl" radius="md">
            <Stack gap="lg">
              <Title order={2} size="h3">
                {bootstrap ? "Set Up Studio" : "Welcome Back"}
              </Title>
              {bootstrap && (
                <Text size="sm" c="dimmed">
                  Create the recovery administrator for your workspace.
                </Text>
              )}
              {/* Signing out is news, not a problem; the other outcomes are failures. */}
              {outcome && (
                <Alert color={query.get("sign-in") === "signed-out" ? "gray" : "red"}>
                  {outcome}
                </Alert>
              )}
              {status.data?.oidc && (
                <>
                  <Button
                    component="a"
                    href={oidcStart}
                    variant="default"
                    fullWidth
                    onClick={rememberSignInDestination}
                  >
                    Sign In with {status.data.oidc.label}
                  </Button>
                  <Divider label="Or Continue with Email" labelPosition="center" />
                </>
              )}
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  signIn.mutate();
                }}
              >
                <Stack>
                  <TextInput
                    label="Email"
                    type={bootstrap ? "email" : "text"}
                    autoComplete="username"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.currentTarget.value)}
                  />
                  <PasswordInput
                    label="Password"
                    autoComplete={bootstrap ? "new-password" : "current-password"}
                    minLength={bootstrap ? 8 : undefined}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.currentTarget.value)}
                  />
                  {signIn.error && <Alert color="red">{signIn.error.message}</Alert>}
                  <Button
                    type="submit"
                    leftSection={bootstrap ? <icons.add size={16} /> : undefined}
                    loading={signIn.isPending}
                    fullWidth
                    mt="sm"
                  >
                    {bootstrap ? "Create Administrator" : "Sign In"}
                  </Button>
                </Stack>
              </form>
            </Stack>
          </Paper>
        </Stack>
      </Container>
    </Stack>
  );
}
