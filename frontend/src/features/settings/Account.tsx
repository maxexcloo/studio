import { Badge, Stack, Switch, Text } from "@mantine/core";
import { api, keys } from "studio-web";
import type { StudioResponse } from "studio-web/types";

import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useAccount, useIsAdmin, usePlugin } from "../auth/AccountGate";
import { useKeepRecent } from "../generation/composer/recentData";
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
 * is signed in. Studio signs in through single sign-on, so there is no password to change here.
 */
export function Account() {
  const account = useAccount().data;
  const admin = useIsAdmin();
  const mcp = usePlugin("mcp");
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
            {admin ? "Administrator" : "User"}
          </Badge>
        </SettingRow>
      </SettingGroup>
    </Stack>
  );
}
