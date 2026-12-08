import { Badge, Button, Stack, Switch, Text } from "@mantine/core";
import { useState } from "react";
import { api, keys } from "studio-web";
import type { StudioResponse } from "studio-web/types";

import { PhoneModal } from "../../ui/PhoneModal";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useAccount, useIsAdmin, useLocalSignIn, usePlugin } from "../auth/AccountGate";
import { useKeepRecent } from "../generation/composer/recentData";
import { ChangePassword } from "./ChangePassword";
import { McpTokens } from "./McpTokens";
import { Sessions } from "./Sessions";
import { useSave } from "./useSave";

type Me = StudioResponse<"GET /api/me">;

/** Uncensored is the one feature a person turns off for themselves; groups decide the rest. */
function useUncensored() {
  return useSave<Me, boolean>({
    queryKey: keys.me,
    // Studio answers with the account alone, so /api/me refetches for its plugins and version.
    run: async (on) => {
      await api.request("PUT /api/me/features", { body: { uncensoredModels: !on } });
    },
    apply: (account, on) => ({
      ...account,
      access: {
        ...account.access,
        features: { ...account.access.features, uncensoredModels: on },
      },
    }),
  });
}

/** What Studio offers this account as it makes things. */
function Content() {
  const features = useAccount().data?.access.features ?? {};
  const uncensored = useUncensored();
  const recent = useKeepRecent();
  return (
    <SettingGroup title="Content">
      <SettingRow
        label="Keep Recent Prompts"
        description="Offer your recent prompts in the composer's history. Pinned prompts stay either way."
      >
        <Switch
          aria-label="Keep Recent Prompts"
          checked={!!recent.keep}
          disabled={!recent.loaded}
          onChange={(event) => recent.change.mutate(event.currentTarget.checked)}
        />
      </SettingRow>
      <SettingRow
        label="Uncensored"
        description="Offer uncensored models and allow explicit prompt ideas and Dream themes."
      >
        <Switch
          aria-label="Uncensored"
          checked={!!features.uncensoredModels}
          onChange={(event) => uncensored.mutate(event.currentTarget.checked)}
        />
      </SettingRow>
    </SettingGroup>
  );
}

/**
 * Settings › Account: who is signed in, what Studio offers them, MCP access and where the account
 * is signed in, with Change Password… where Studio signs in with its own passwords.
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
      <Content />
      {mcp && <McpTokens />}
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
