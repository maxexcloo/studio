import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const { values } = parseArgs({ options: { demo: { type: "boolean" } } });

// The preferred port, or a free one when another checkout already holds it.
function freePort(preferred: number | string): Promise<string> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", (error) => (preferred ? resolve(freePort(0)) : reject(error)));
    probe.listen(Number(preferred), "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(String(port)));
    });
  });
}

const dataDir =
  process.env.STUDIO_DATA_DIR || path.join(root, "data", values.demo ? "demo" : "development");
// One instance per data folder: two backends on one folder keep separate in-memory state, such as
// result numbers, and corrupt it.
const lock = path.join(dataDir, ".dev.lock");
fs.mkdirSync(dataDir, { recursive: true });
try {
  fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  const holder = Number(fs.readFileSync(lock, "utf8"));
  const running = (() => {
    try {
      return process.kill(holder, 0);
    } catch (problem) {
      return (problem as NodeJS.ErrnoException).code === "EPERM";
    }
  })();
  if (running) {
    console.error(`Another Studio preview (process ${holder}) is using ${dataDir}.`);
    process.exit(1);
  }
  // A preview that crashed left its lock behind.
  fs.writeFileSync(lock, String(process.pid));
}
process.once("exit", () => fs.rmSync(lock, { force: true }));
const apiPort = await freePort(process.env.STUDIO_DEV_API_PORT || 18787);
const pagePort = await freePort(process.env.STUDIO_DEV_PORT || 5173);
// The shell overrides these. Image Search downloads about 690 MB of models.
const environment: NodeJS.ProcessEnv = {
  HOST: "127.0.0.1",
  STUDIO_ENV_FILE: path.join(dataDir, ".env"),
  STUDIO_IMAGE_SEARCH: "0",
  STUDIO_MULTI_USER: "0",
  ...process.env,
  PORT: apiPort,
  STUDIO_DATA_DIR: dataDir,
  STUDIO_DEV_API_PORT: apiPort,
  STUDIO_DEV_PORT: pagePort,
};
// A fake ComfyUI that finishes every run with a plain picture, in place of a GPU worker.
const demoWorker = values.demo
  ? await (await import("./backend/fixtures/demo-worker.ts")).startDemoWorker(dataDir)
  : undefined;
if (demoWorker)
  environment.STUDIO_WORKERS = JSON.stringify([
    { id: "demo", name: "Demo", url: demoWorker.url, capabilities: ["image", "video"] },
  ]);

const children = [
  spawn(process.execPath, ["--watch", "--watch-preserve-output", "backend/index.ts"], {
    cwd: root,
    env: environment,
    stdio: "inherit",
  }),
  spawn(
    process.execPath,
    ["node_modules/vite/bin/vite.js", "--config", "frontend/vite.config.ts"],
    { cwd: root, env: environment, stdio: "inherit" },
  ),
];
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  demoWorker?.close();
  process.exitCode = code;
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => stop());
for (const child of children) {
  child.once("error", (error) => {
    console.error(error.message);
    stop(1);
  });
  child.once("exit", (code) => stop(code ?? 1));
}
console.log(
  `Studio preview: http://localhost:${pagePort} (${values.demo ? "demo worker" : "isolated development data"}; lifecycle control disabled)`,
);
