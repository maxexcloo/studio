import { Alert, Button, Center, Container, Paper, Stack, Text, Title } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { StudioError, queries, useStreamState } from "studio-web";

import { LoadingState } from "../../ui/LoadingState";
import { StudioLogo } from "../../ui/StudioLogo";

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

/** A group feature, on unless the account's group turns it off. */
export function useGroupFeature(feature: string) {
  return useAccount().data?.access.features?.[feature] !== false;
}

export function AccountGate({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const account = useAccount();
  const stream = useStreamState();
  const [signedOut] = useState(
    () => new URLSearchParams(location.search).get("sign-in") === "signed-out",
  );
  const unauthorised = account.error instanceof StudioError && account.error.status === 401;
  // Signed out with single sign-on goes straight to it, unless the account just signed out.
  const toSignIn = unauthorised && !signedOut;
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
  if (account.isPending || toSignIn)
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
            {account.error?.message}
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
                Welcome Back
              </Title>
              {/* Signing out is news, not a problem. */}
              <Alert color="gray">Signed out.</Alert>
              <Button component="a" href={login} fullWidth onClick={rememberDestination}>
                Sign In
              </Button>
            </Stack>
          </Paper>
        </Stack>
      </Container>
    </Stack>
  );
}
