import { Center, Stack, Text } from "@mantine/core";

import { AccountGate } from "./features/auth/AccountGate";
import { StudioLogo } from "./ui/StudioLogo";

export function App() {
  return (
    <AccountGate>
      <Center h="100dvh">
        <Stack align="center" gap="xs">
          <StudioLogo order={1} />
          <Text c="dimmed">The web app is moving onto this server.</Text>
        </Stack>
      </Center>
    </AccountGate>
  );
}
