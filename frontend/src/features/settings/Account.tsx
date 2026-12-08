import { Badge, Button, Stack, Text } from "@mantine/core";
import { useState } from "react";

import { PhoneModal } from "../../ui/PhoneModal";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useAccount, useIsAdmin, useLocalSignIn, usePlugin } from "../auth/AccountGate";
import { ChangePassword } from "./ChangePassword";
import { McpTokens } from "./McpTokens";
import { Devices, Notifications } from "./Notifications";
import { Sessions } from "./Sessions";

/**
 * Settings › Account: who is signed in, MCP access, notifications and where the account is signed
 * in, with Change Password… where Studio signs in with its own passwords.
 */
export function Account() {
  const account = useAccount().data;
  const admin = useIsAdmin();
  const mcp = usePlugin("mcp");
  const local = useLocalSignIn();
  const [changing, setChanging] = useState(false);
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
            {admin ? "Administrator" : account?.groupName}
          </Badge>
        </SettingRow>
        {local && (
          <SettingRow label="Password">
            <Button variant="default" size="compact-sm" onClick={() => setChanging(true)}>
              Change…
            </Button>
          </SettingRow>
        )}
      </SettingGroup>
      <PhoneModal opened={changing} onClose={() => setChanging(false)} title="Change Password">
        {changing && <ChangePassword onClose={() => setChanging(false)} />}
      </PhoneModal>
    </Stack>
  );
}
