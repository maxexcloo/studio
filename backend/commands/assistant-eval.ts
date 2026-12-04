// Replays the prompt assistant's eval cases (backend/fixtures/assistant-evals/) against the live
// Bifrost gateway and scores the replies: `mise run eval:assistant`. On demand only, never in CI.
// It uses STUDIO_ASSISTANT_URL, _KEY and _CLOUD_MODEL (the model it replays on) from the
// environment. `--record` writes the live replies back as the recorded ones CI replays; review
// that diff before committing it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Isolated from the real data folder, with a synthetic Uncensored preset so the eval set's
// "uncensored-couple" case resolves: the live deployment's own uncensored wording is not test data.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studio-assistant-eval-"));
process.env.STUDIO_DATA_DIR = directory;
process.on("exit", () => fs.rmSync(directory, { recursive: true, force: true }));
const [{ evalsDir, loadEvals, runEvals }, { gatewaySettings }, { seedUncensoredStyles }] =
  await Promise.all([
    import("../assistant-evals.ts"),
    import("../providers/assistant.ts"),
    import("../fixtures/uncensored-styles.js"),
  ]);
seedUncensoredStyles(directory);

const record = process.argv.includes("--record");
let settings;
try {
  settings = gatewaySettings(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(2);
}
if (!settings) {
  console.error(
    "Set STUDIO_ASSISTANT_URL, STUDIO_ASSISTANT_KEY and STUDIO_ASSISTANT_CLOUD_MODEL to replay the evals live.",
  );
  process.exit(2);
}

const evals = loadEvals();
const replies = Object.fromEntries(
  Object.keys(evals).map((kind) => [kind, new Map<string, string>()]),
);
console.log(
  `Replaying ${Object.values(evals).reduce((sum, set) => sum + set.cases.length, 0)} cases on ${settings.cloud}…`,
);
const { results, passed, total } = await runEvals({
  evals,
  environment: process.env,
  fetchImpl: fetch,
  onReply: (kind, id, content) => replies[kind]?.set(id, content),
});

for (const [kind, items] of Object.entries(results)) {
  console.log(`\n${kind}`);
  for (const item of items) {
    const failed = item.checks.filter((check) => !check.ok);
    console.log(
      `  ${item.ok ? "pass" : "FAIL"}  ${item.id}${failed.length ? `: ${failed.map((check) => `${check.name}${check.detail ? ` (${check.detail})` : ""}`).join("; ")}` : ""}`,
    );
  }
}
console.log(`\n${passed} of ${total} passed.`);

if (record) {
  for (const kind of Object.keys(replies)) {
    const file = path.join(evalsDir, `${kind}.json`);
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const item of data.cases)
      if (replies[kind].has(item.id)) item.recorded = replies[kind].get(item.id);
    fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  }
  console.log("Recorded the live replies. Review the fixture diff before committing it.");
}
process.exit(passed === total ? 0 : 1);
