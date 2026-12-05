import { Badge, Stack, Text } from "@mantine/core";

import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useAccount, useIsAdmin, usePlugin } from "../auth/AccountGate";
import { McpTokens } from "./McpTokens";
import { Devices, Notifications } from "./Notifications";
import { Sessions } from "./Sessions";

/**
 * Settings › Account: who is signed in, MCP access, notifications and where the account is signed
 * in. Studio signs in through single sign-on, so there is no password to change here.
 */
export function Account() {
  const account = useAccount().data;
  const admin = useIsAdmin();
  const mcp = usePlugin("mcp");
  return (
    <Stack gap="lg">
      {/* Groups run A–Z. */}
      <Devices />
      {mcp && <McpTokens />}
      <Notifications />
      <Sessions />
      <SettingGroup title="Sign-In">
        <SettingRow label="Name">
          <Text size="sm">{account?.name}</Text>
        </SettingRow>
        <SettingRow
          label="Access"
          description={
            admin
              ? "Administrators use everything and manage Studio settings and accounts."
              : "Your access group, set by an administrator, decides the models and features you can use."
          }
        >
          <Badge miw="max-content" color="gray">
            {admin ? "Administrator" : "User"}
          </Badge>
        </SettingRow>
      </SettingGroup>
    </Stack>
  );
}
