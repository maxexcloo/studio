// Sample Administration records: accounts, groups and usage limits.
import { f, type Kind, type Rec, ro } from "@/plugins/library/data";

export const ADMIN_KINDS: Record<string, Kind> = {
  accounts: { delete: "Remove Account", noun: "Account", plural: "Accounts" },
  groups: { delete: "Delete Group", noun: "Group", plural: "Groups" },
  limits: { delete: "Remove Limit", noun: "Limit", plural: "Usage Limits" },
};

export const ADMIN_RECORDS: Record<string, Rec[]> = {
  accounts: [
    {
      detail: "Admins · signed in with single sign-on",
      fields: [
        f("Name", "Max"),
        f("Email", "max@example.com"),
        f("Groups", "Admins"),
        f("Default Model", "Aurora XL"),
      ],
      id: "max",
      switches: [
        { label: "Administrator", on: true },
        { label: "Can Sign In", on: true },
      ],
      title: "Max",
    },
    {
      detail: "Members · last active yesterday",
      fields: [
        f("Name", "Sam"),
        f("Email", "sam@example.com"),
        f("Groups", "Members"),
        f("Default Model", "Aurora XL"),
      ],
      id: "sam",
      switches: [
        { label: "Administrator", on: false },
        { label: "Can Sign In", on: true },
      ],
      title: "Sam",
    },
    {
      detail: "Guests · invited, not signed in yet",
      fields: [
        f("Name", "Guest Viewer"),
        f("Email", "guest@example.com"),
        f("Groups", "Guests"),
        f("Default Model", "Lumen Turbo"),
      ],
      id: "guest",
      primary: "Resend Invite",
      switches: [
        { label: "Administrator", on: false },
        { label: "Can Sign In", on: false },
      ],
      title: "Guest Viewer",
    },
  ],
  groups: ["Admins", "Members", "Guests"].map((name, index) => ({
    detail: `${[1, 4, 2][index]} people · default model Aurora XL`,
    fields: [
      f("Name", name),
      f("Default Model", "Aurora XL"),
      ro("Members", ["Max", "Sam, Ada, Lee, Kai", "Guest Viewer, Rin"][index] ?? ""),
    ],
    id: name.toLowerCase(),
    switches: ["Video", "Dream", "Chat", "Civitai & Reddit", "Uncensored Styles"].map(
      (label, flag) => ({
        label,
        on: flag < 5 - index * 2,
      }),
    ),
    title: name,
  })),
  limits: ["Admins", "Members", "Guests"].map((name, index) => ({
    detail:
      index === 0
        ? "No limits"
        : `${[0, 200, 20][index]} images, ${[0, 20, 0][index]} videos a day`,
    fields: [
      ro("Group", name),
      f("Images a Day", String([0, 200, 20][index])),
      f("Videos a Day", String([0, 20, 0][index])),
      f("Jobs at Once", String([4, 2, 1][index])),
    ],
    id: name.toLowerCase(),
    title: name,
  })),
};
