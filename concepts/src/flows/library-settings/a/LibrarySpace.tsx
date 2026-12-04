import { useState } from "react";

import { type Selection, Split } from "@/plugins/settings/Split";

export default function LibrarySpace() {
  const [selection, setSelection] = useState<Selection>();
  return (
    <Split
      onSelect={setSelection}
      places={["library", "sources"]}
      selection={selection}
      title="Library"
    />
  );
}
