import { fork } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));

export async function startStudio(env: NodeJS.ProcessEnv) {
  const child = fork("backend/index.ts", [], {
    cwd: projectRoot,
    env: {
      PATH: process.env.PATH,
      STUDIO_ENV_FILE: "/dev/null",
      STUDIO_IMAGE_SEARCH: "0",
      ...env,
      HOST: "127.0.0.1",
      PORT: "0",
    },
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  async function stop() {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    await exited;
  }
  try {
    const [ready] = await Promise.race([
      once(child, "message"),
      once(child, "exit").then(([code, signal]) => {
        throw new Error(`Studio exited before readiness (${code ?? signal}).`);
      }),
    ]);
    const url = new URL(ready.url);
    url.hostname = "127.0.0.1";
    return { url: url.origin, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
