import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api";
import type { Account } from "../../types";
import { modelsQuery } from "../generation/GenerationProvider";
import type { GatewayAccounts } from "./ChatGatewayAccounts";
import type { McpTokenStatus } from "./PersonalMcpToken";

export interface AccessGroup {
  id: string;
  name: string;
  allModels: boolean;
  generationProfiles: string[];
  features: Record<string, boolean>;
}
export interface Administration {
  gateway?: GatewayAccounts;
  accounts: Account[];
  accessProfiles: AccessGroup[];
  availableProfiles: string[];
  defaultAccessProfileId: string;
}

export const accountAdminQuery = queryOptions({
  queryKey: ["account-admin"],
  queryFn: () => api<Administration>("/api/accounts/admin"),
});
export function useAdministration() {
  const client = useQueryClient();
  const admin = useQuery(accountAdminQuery);
  const refresh = () => {
    void client.invalidateQueries({ queryKey: accountAdminQuery.queryKey });
    void client.invalidateQueries({ queryKey: modelsQuery.queryKey });
  };
  return { admin, refresh };
}

/** Settings › Groups: what each access group may use, and the group new accounts join. */

/** The signed-in account's own record and MCP token state (Settings › Account). */
export const ownAccountQuery = queryOptions({
  queryKey: ["own-account"],
  queryFn: () => api<{ account: Account; mcp?: McpTokenStatus }>("/api/accounts/me"),
});
