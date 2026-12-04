import path from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    apply: { type: "boolean" },
    "data-dir": { type: "string" },
  },
});
if (!values["data-dir"]) throw new Error("Provide --data-dir for an offline migration.");

process.env.STUDIO_DATA_DIR = path.resolve(values["data-dir"]);
const { runtimeMigrations } = await import("../persistence/runtime-migrations.ts");
const result = await runtimeMigrations(process.env.STUDIO_DATA_DIR, {
  apply: values.apply,
});
console.log(JSON.stringify(result, null, 2));
if (Object.values(result).some((step) => step.conflicts?.length || step.failed?.length))
  process.exitCode = 1;
