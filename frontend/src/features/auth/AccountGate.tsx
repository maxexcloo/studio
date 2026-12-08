import { Alert, Button, Center, Container, Paper, Stack, Text, Title } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { StudioError, queries, unreachable, useStreamState } from "studio-web";

import { LoadingState } from "../../ui/LoadingState";
import { StudioLogo } from "../../ui/StudioLogo";
import { LocalSignIn } from "./LocalSignIn";

// Studio's callback always returns to "/", so this tab remembers the page it signed in from.
const destinationKey = "studio-sign-in-destination";
const login = "/api/auth/login";

function rememberDestination() {
  if (sessionStorage.getItem(destinationKey)) return;
  const here = new URL(location.href);
  here.searchParams.delete("sign-in");
  sessionStorage.setItem(destinationKey, here.pathname + here.search + here.hash);
}

export function useAccount() {
  return useQuery(queries.me());
}

/** Unknown until the account loads, so administrator-only UI never flashes in. */
export function useIsAdmin() {
  return useAccount().data?.role === "administrator";
}

/** Whether Studio signs people in, rather than serving one local account. */
export function useMultiUser() {
  return useQuery(queries.deployment()).data?.singleUser === false;
}

/** Whether people sign in with a Studio username and password, which administrators set. */
export function useLocalSignIn() {
  return useQuery(queries.signIn()).data?.mode === "local";
}

/** A group feature, on unless the account's group turns it off. */
export function useGroupFeature(feature: string) {
  return useAccount().data?.access.features?.[feature] !== false;
}

/** A plugin Studio runs that the account's group also allows, such as Dream. */
export function usePlugin(plugin: string) {
  const account = useAccount().data;
  return !!account?.enabledPlugins?.includes(plugin) && account.access.features?.[plugin] !== false;
}

// What the sign-in callback reports; any outcome stops the automatic redirect to single sign-on.
const outcomes: Record<string, { colour: string; message: string }> = {
  failed: { colour: "red", message: "Single sign-on did not complete. Try again." },
  refused: {
    colour: "red",
    message: "This account is disabled or was deleted. Ask an administrator.",
  },
  // Signing out is news, not a problem.
  "signed-out": { colour: "gray", message: "Signed out." },
  unavailable: { colour: "red", message: "Single sign-on is unavailable right now." },
};

export function AccountGate({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const account = useAccount();
  const stream = useStreamState();
  const [outcome] = useState(
    () => outcomes[new URLSearchParams(location.search).get("sign-in") ?? ""],
  );
  const unauthorised = account.error instanceof StudioError && account.error.status === 401;
  const signIn = useQuery({ ...queries.signIn(), enabled: unauthorised });
  const local = signIn.data?.mode === "local";
  // Signed out with single sign-on goes straight to it, unless a sign-in just ended or failed;
  // local sign-in asks here.
  const toSignIn = unauthorised && !outcome && !!signIn.data && !local;
  useEffect(() => {
    if (toSignIn) {
      rememberDestination();
      location.replace(login);
    }
  }, [toSignIn]);
  // A session that ends while Studio is open shows the sign-in again.
  const { refetch } = account;
  useEffect(() => {
    if (stream.status === "signed-out") void refetch();
  }, [stream.status, refetch]);
  const signedIn = Boolean(account.data);
  useEffect(() => {
    const destination = sessionStorage.getItem(destinationKey);
    if (!signedIn || destination === null) return;
    sessionStorage.removeItem(destinationKey);
    if (destination.startsWith("/") && !destination.startsWith("//"))
      void navigate(destination, { replace: true });
  }, [navigate, signedIn]);
  if (account.isPending || toSignIn || (unauthorised && signIn.isPending))
    return (
      <Center h="100dvh">
        <LoadingState fill label="Loading Studio" />
      </Center>
    );
  if (account.data) return children;
  if (!unauthorised)
    return (
      <Container py="xl">
        <Alert color="red" title="Can't Reach Studio">
          <Stack gap="sm" align="flex-start">
            {account.error?.message !== unreachable && account.error?.message}
            <Button onClick={() => void refetch()}>Retry</Button>
          </Stack>
        </Alert>
      </Container>
    );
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
                {local && signIn.data?.setUp ? "Set Up Studio" : "Welcome Back"}
              </Title>
              {outcome && <Alert color={outcome.colour}>{outcome.message}</Alert>}
              {local ? (
                <LocalSignIn setUp={!!signIn.data?.setUp} />
              ) : (
                <Button component="a" href={login} fullWidth onClick={rememberDestination}>
                  Sign In
                </Button>
              )}
            </Stack>
          </Paper>
        </Stack>
      </Container>
    </Stack>
  );
}
