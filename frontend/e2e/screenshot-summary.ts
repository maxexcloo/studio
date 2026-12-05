// Writes test-results/screenshots.md: each screen and viewport, how much it changed from the
// baseline and where its images are, for CI's job summary.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import type { FullConfig, Reporter, TestCase, TestResult } from "@playwright/test/reporter";

export default class ScreenshotSummary implements Reporter {
  private config!: FullConfig;
  private root = "";
  // By test, so a retry replaces its earlier attempt.
  private rows = new Map<string, string>();

  onBegin(config: FullConfig) {
    this.config = config;
    // Paths are relative to frontend/, where Playwright runs.
    this.root = dirname(config.configFile!);
  }

  onTestEnd(test: TestCase, result: TestResult) {
    const project = test.parent.project();
    if (!project?.name.startsWith("screenshots-") || result.status === "skipped") return;
    const path = (suffix: string) => {
      const file = result.attachments.find((attachment) => attachment.name.endsWith(suffix))?.path;
      return file ? `\`${relative(this.root, file)}\`` : "";
    };
    const change =
      result.status === "passed"
        ? (result.annotations.find((annotation) => annotation.type === "screenshot")?.description ??
          (this.config.updateSnapshots === "all" ? "Updated" : "Unchanged"))
        : `**Failed to render** (${result.status})`;
    const baseline = relative(
      this.root,
      join(project.testDir, "screenshots", project.name, `${test.title}.png`),
    );
    this.rows.set(
      test.id,
      `| ${test.title} | ${project.name.replace("screenshots-", "")} | ${change} | ${path("-actual.png")} | \`${baseline}\` | ${path("-diff.png")} |`,
    );
  }

  onEnd() {
    if (!this.rows.size) return;
    const outputDir = this.config.projects[0]!.outputDir;
    const table = [
      "## Screenshots",
      "",
      "| Screen | Viewport | Change | Current | Baseline | Diff |",
      "| --- | --- | --- | --- | --- | --- |",
      ...[...this.rows.values()].sort(),
      "",
    ].join("\n");
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(join(outputDir, "screenshots.md"), table);
  }
}
