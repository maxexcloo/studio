// Administration, for administrators only: accounts and the services Studio depends on.
import { useAdmin, useServices } from "@/data/settings";
import type { Tone } from "@/ui/types";

import type { Page } from "./pages";

const TONES: Record<string, Tone> = {
  configured: "ok",
  offline: "bad",
  ready: "ok",
  unavailable: "warn",
};

export function useAdminPages(admin: boolean): Page[] {
  const state = useAdmin(admin);
  const services = useServices(admin);
  if (!admin) return [];
  return [
    {
      group: "Administration",
      icon: "person",
      id: "accounts",
      sections: [
        {
          fields: (state.data?.accounts ?? []).map((account) => ({
            badge: account.disabled ? "Disabled" : undefined,
            description: account.identity,
            id: String(account.id),
            kind: "value" as const,
            label: account.name,
            value: account.role === "administrator" ? "Administrator" : "Member",
          })),
          footer: state.isError ? "Accounts could not load." : undefined,
          id: "accounts",
        },
      ],
      title: "Accounts",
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
