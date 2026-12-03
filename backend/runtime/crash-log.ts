/**
 * What Studio logs when something goes wrong, one line per event on stdout and
 * stderr, which the container runtime keeps.
 *
 * - A crash (an uncaught exception) is logged with its stack before the process exits.
 * - A promise rejection nobody handled is logged and the server keeps going:
 *   Node would otherwise stop the whole studio for one failed side task.
 * - A worker going away and coming back is logged (comfy/backends.js), so it can
 *   be told apart from Studio itself going down.
 *
 * Nothing about prompts, images or file names goes in: only what happened.
 */

function write(level: "info" | "warn" | "error" | "fatal", message: string, extra?: unknown) {
  const line = `${new Date().toISOString()} ${level.padEnd(5)} ${message}${extra ? ` ${JSON.stringify(extra)}` : ""}`;
  if (level === "info") console.log(line);
  else console.error(line);
  return line;
}

/** Something worth knowing later; `extra` is a small object of numbers and flags. */
export function logEvent(message: string, extra?: unknown) {
  return write("info", message, extra);
}
export function logWarning(message: string, extra?: unknown) {
  return write("warn", message, extra);
}

/** For modules that take a `log` with console's shape: info, warn and error as lines like these. */
export const logger = {
  info: (message: string) => logEvent(message),
  warn: (message: string) => logWarning(message),
  error: (message: string, error?: unknown) =>
    write("error", message, error === undefined ? undefined : describe(error)),
};

function describe(error: unknown) {
  if (error instanceof Error) {
    const failure = error as Error & { code?: unknown; cause?: { code?: unknown } };
    const code = failure.code || failure.cause?.code;
    return {
      name: error.name,
      message: error.message,
      // ECONNREFUSED (nothing listening) versus ETIMEDOUT/EHOSTUNREACH (the host is gone).
      ...(code ? { code } : {}),
      stack: String(error.stack || "")
        .split("\n")
        .slice(0, 12)
        .join(" | "),
    };
  }
  return { message: String(error) };
}

export function logCrash(error: unknown) {
  write("fatal", "Crashed: uncaught exception", describe(error));
}

export function logRejection(reason: unknown) {
  write("error", "Unhandled promise rejection (kept running)", describe(reason));
}
