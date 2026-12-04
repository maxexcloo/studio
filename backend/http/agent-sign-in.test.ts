import assert from "node:assert/strict";
import net from "node:net";
import path from "node:path";
import { text } from "node:stream/consumers";
import test from "node:test";

import { temporaryFolder } from "../fixtures/temporary.ts";

const temporary = temporaryFolder(
  "studio-agent-sign-in-",
  () => new Promise((resolve) => server.close(resolve)),
);
process.env.STUDIO_DATA_DIR = path.join(temporary, "data");
const store = await import("../account/account-store.ts");
const { listenForAgentSignIn } = await import("./agent-sign-in.ts");
const socketPath = path.join(temporary, "sign-in.sock");
const server = listenForAgentSignIn(socketPath);

async function ask(email: string) {
  const socket = net.connect(socketPath);
  socket.end(email);
  return JSON.parse(await text(socket));
}

test("signs in only the account with the given email, and logs no session", async (t) => {
  const own = await store.createLocalAccount({
    username: "max@example.com",
    password: "a long password one",
  });
  await store.createLocalAccount({
    username: "ginny@example.com",
    password: "a long password two",
  });
  const logged: string[] = [];
  t.mock.method(console, "log", (line: string) => logged.push(line));

  const reply = await ask("Max@Example.com\n");
  assert.equal(reply.name, "studio_account");
  assert.equal(store.accountSession(reply.value)?.userId, own.id);
  assert.equal(
    logged.some((line) => line.includes(reply.value)),
    false,
  );

  assert.deepEqual(await ask("someone@example.com"), { error: "No account has that email." });
});
