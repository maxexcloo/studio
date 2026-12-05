// Settings › Cloud: today's cloud generations against the daily limit and the local models work
// falls back to. Administrators also see
// the text providers' credits with their dashboards, and can raise an account's limit for today.
import { Linking } from "react-native";

import { useAdminState } from "@/data/admin";
import {
  amountLabel,
  resetLabel,
  useCloudUsage,
  useFallbacks,
  useRaiseQuota,
  useTextCredits,
} from "@/data/cloud";
import { useMe } from "@/data/settings";
import { prompt } from "@/ui/feedback";
import { FormView } from "@/ui/Form";
import type { Field, FormSection } from "@/ui/types";

const openLink = (title: string, url: string): Field => ({
  action: { icon: "share", key: "open", onPress: () => void Linking.openURL(url), title: "Open" },
  id: `link-${url}`,
  kind: "button",
  label: title,
});

export default function CloudPage() {
  const admin = useMe().data?.role === "administrator";
  const usage = useCloudUsage();
  const fallbacks = useFallbacks().data?.data ?? [];
  const credits = useTextCredits(admin);
  const accounts = useAdminState(admin).data?.accounts ?? [];
  const raise = useRaiseQuota();
  const today = usage.data;

  const add = async (accountId: number, name: string) => {
    const answer = await prompt({
      confirm: "Add",
      message: `Extra cloud generations ${name} may make today.`,
      placeholder: "10",
      title: "Raise Today's Limit",
    });
    const additional = Number(answer);
    if (Number.isInteger(additional) && additional > 0) raise.mutate({ accountId, additional });
  };

  const sections: FormSection[] = [
    {
      fields: today
        ? [
            {
              id: "used",
              kind: "value",
              label: "Generations",
              value: `${today.used} of ${today.limit}`,
            },
            { id: "resets", kind: "value", label: "Resets", value: resetLabel(today.resetsAt) },
          ]
        : [{ id: "loading", kind: "note", text: usage.isError ? "Usage could not load." : "…" }],
      footer: "Grok's image and video models count against a daily limit for each account.",
      id: "usage",
      title: "Today",
    },
    ...(fallbacks.length
      ? [
          {
            fields: fallbacks.map(({ kind, model }): Field => ({
              id: kind,
              kind: "value",
              label: kind === "cloud.video" ? "Videos" : "Images",
              value: model,
            })),
            footer:
              "Cloud work runs on these local models when Grok refuses it or the limit is used.",
            id: "fallbacks",
            title: "Fallback",
          },
        ]
      : []),
  ];
  if (admin) {
    const providers = credits.data?.providers ?? [];
    sections.push({
      fields: [
        ...providers.flatMap((provider): Field[] => [
          {
            description: provider.reason,
            id: provider.provider,
            kind: "value",
            label: provider.label,
            tone: provider.reason ? "warn" : undefined,
            value:
              provider.amounts?.map(amountLabel).join(", ") ||
              (provider.reason ? "Unavailable" : "—"),
          },
          ...(provider.dashboardUrl
            ? [openLink(`${provider.label} Dashboard`, provider.dashboardUrl)]
            : []),
        ]),
        ...(credits.data?.dashboards ?? []).map((dashboard) =>
          openLink(dashboard.label, dashboard.url),
        ),
      ],
      footer: credits.isError
        ? "Credits could not load."
        : credits.isSuccess && providers.length === 0
          ? "No text providers report credits."
          : undefined,
      id: "credits",
      title: "Text Credits",
    });
    sections.push({
      fields: [
        {
          actions: accounts.map((account) => ({
            key: String(account.id),
            onPress: () => void add(account.id, account.name),
            title: account.name,
          })),
          id: "raise",
          kind: "menu",
          label: "Raise Today's Limit",
        },
      ],
      id: "limits",
      title: "Limits",
    });
  }
  return <FormView sections={sections} />;
}
