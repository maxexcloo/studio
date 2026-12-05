// A Library or Settings page: rows from a schema, or a body that loads its own data when it opens.
import type { ReactNode } from "react";

import type { FormSection, IconName } from "@/ui/types";

export type Page = {
  group: string;
  icon: IconName;
  id: string;
  title: string;
} & ({ body: ReactNode } | { sections: FormSection[] });

export { useLibraryPages } from "./libraryPages";
export { useSettingsPages } from "./settingsPages";
