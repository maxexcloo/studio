import { expect, test } from "vitest";

import type { LibraryTemplate } from "../../api/types.gen";
import { templateGroups } from "./template-menu";

// Safari before 17.4 has no Map.groupBy; grouped themes must still list there.
test("grouped themes list in a submenu per group without Map.groupBy", () => {
  const groupBy = Map.groupBy;
  // @ts-expect-error: an older engine's Map
  delete Map.groupBy;
  try {
    const style = (name: string, group?: string) => ({ id: name, name, group }) as LibraryTemplate;
    const items = templateGroups(
      [style("Twist"), style("Reveal", "Camera"), style("Orbit", "Camera")],
      () => {},
    );
    expect(items.map((i) => i.label)).toEqual(["Camera", "Twist"]);
    expect(items[0]!.items?.map((i) => i.label)).toEqual(["Orbit", "Reveal"]);
  } finally {
    Map.groupBy = groupBy;
  }
});
