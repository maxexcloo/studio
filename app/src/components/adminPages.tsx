// Administration, for administrators only: accounts, groups, uncensored models and the services
// Studio depends on.
import { useServices } from "@/data/settings";
import type { Tone } from "@/ui/types";

import { AdminAccounts } from "./admin/Accounts";
import { AdminGroups, AdminModelPolicy } from "./admin/Groups";
import type { Page } from "./pages";

const TONES: Record<string, Tone> = {
  configured: "ok",
  offline: "bad",
  ready: "ok",
  unavailable: "warn",
};

export function useAdminPages(admin: boolean): Page[] {
  const services = useServices(admin);
  if (!admin) return [];
  return [
    {
      body: <AdminAccounts />,
      group: "Administration",
      icon: "person",
      id: "accounts",
      title: "Accounts",
    },
    {
      body: <AdminGroups />,
      group: "Administration",
      icon: "library",
      id: "groups",
      title: "Groups",
    },
    {
      body: <AdminModelPolicy />,
      group: "Administration",
      icon: "flag",
      id: "model-policy",
      title: "Uncensored Models",
    },
    {
      group: "Administration",
      icon: "options",
      id: "services",
      sections: [
        {
          fields: (services.data ?? []).map((service) => ({
            description: `${service.models} ${service.models === 1 ? "Model" : "Models"}`,
            id: service.id,
            kind: "value" as const,
            label: service.id,
            tone: TONES[service.state],
            value: service.state[0]?.toUpperCase() + service.state.slice(1),
          })),
          footer: services.isError ? "Service status could not load." : undefined,
          id: "services",
        },
      ],
      title: "Services",
    },
  ];
}
