import { appendFileSync } from "node:fs";

import type { FullConfig, Reporter, Suite } from "@playwright/test/reporter";

const seconds = (milliseconds: number) => (milliseconds / 1000).toFixed(1);

export default class TimingReporter implements Reporter {
  private suite!: Suite;

  onBegin(_config: FullConfig, suite: Suite) {
    this.suite = suite;
  }

  onEnd() {
    const tests = this.suite.allTests().flatMap((test) => {
      const attempts = test.results.filter(({ status }) => status !== "skipped");
      if (!attempts.length) return [];
      return {
        name: test.titlePath().filter(Boolean).join(" › "),
        duration: attempts.reduce((total, attempt) => total + attempt.duration, 0),
        retries: attempts.length - 1,
        retryTime: attempts.slice(1).reduce((total, attempt) => total + attempt.duration, 0),
      };
    });
    if (!tests.length) return;

    const retries = tests.reduce((total, test) => total + test.retries, 0);
    const retryTime = tests.reduce((total, test) => total + test.retryTime, 0);
    const header = `Cases run: ${tests.length}. Retry attempts: ${retries} (${seconds(retryTime)}s of test time).`;
    const slowest = tests.sort((a, b) => b.duration - a.duration).slice(0, 10);
    const rows = slowest.map(
      ({ name, duration, retries, retryTime }) =>
        `| ${name.replaceAll("|", "&#124;").replace(/\s+/g, " ")} | ${seconds(duration)}s | ${retries} (${seconds(retryTime)}s) |`,
    );
    const summary = [
      "### Browser Test Timing",
      "",
      header,
      "",
      "| Slowest tests by total attempt time | Duration | Retries |",
      "| --- | ---: | ---: |",
      ...rows,
      "",
    ];
    appendFileSync(process.env.GITHUB_STEP_SUMMARY!, summary.join("\n") + "\n");
    console.log(header);
  }
}
