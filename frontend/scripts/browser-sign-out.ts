// Ends the Studio session in a `mise run browser-sign-in` state file through Studio's own
// sign-out, then deletes the file. The cookie is never printed.
//
//   mise run browser-sign-out <file>
import fs from "node:fs";

const file = process.argv[2];
if (!file) throw new Error("Name the state file browser-sign-in wrote.");
const state = JSON.parse(fs.readFileSync(file, "utf8")) as {
  cookies: { name: string; value: string }[];
  origins: { origin: string }[];
};
const studio = state.origins[0]!.origin;
const response = await fetch(`${studio}/api/auth/logout`, {
  method: "POST",
  headers: { cookie: state.cookies.map((item) => `${item.name}=${item.value}`).join("; ") },
});
if (!response.ok) throw new Error(`${studio} refused the sign-out (${response.status}).`);
fs.rmSync(file);
console.log(`Signed out of ${new URL(studio).host}.`);
