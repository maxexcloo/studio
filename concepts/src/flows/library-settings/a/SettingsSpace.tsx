import { useState } from "react";

import { type Selection, Split } from "@/plugins/settings/Split";

export default function SettingsSpace() {
  const [selection, setSelection] = useState<Selection>();
  return (
    <Split
      onSelect={setSelection}
      places={["personal", "admin", "about"]}
      selection={selection}
      title="Settings"
    />
  );
}
