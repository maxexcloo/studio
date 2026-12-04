import assert from "node:assert/strict";
import os from "node:os";
import test from "node:test";

import { classifyClient } from "./client-trust.ts";
import { hostAllowed, hostnameOf, requestGuard } from "./request-guard.ts";

/** Just enough of an Express request and response for the middleware. */
function run(
  guard: ReturnType<typeof requestGuard>,
  {
    method = "POST",
    path = "/api/gallery/favorite",
    headers = {},
  }: {
    method?: string;
    path?: string;
    headers?: Record<string, string>;
  } = {},
) {
  const lower = Object.fromEntries(
    Object.entries({ host: "localhost:8787", ...headers }).map(([key, value]) => [
      key.toLowerCase(),
      value,
    ]),
  );
  const req = {
    method,
    path,
    headers: lower,
    is(type: string) {
      return String(lower["content-type"] || "").includes(type.split("/")[1]) ? type : false;
    },
  };
  const result = { status: 0, body: null as { reason: string } | null, passed: false };
  const res = {
    status(code: number) {
      result.status = code;
      return this;
    },
    json(body: { reason: string }) {
      result.body = body;
      return this;
    },
  };
  guard(req as Parameters<typeof guard>[0], res as unknown as Parameters<typeof guard>[1], () => {
    result.passed = true;
  });
  return result;
}

const guard = requestGuard();
const networkGuard = requestGuard({ network: true });

test("the studio's own page gets through: same origin plus the header or JSON", () => {
  assert.ok(run(guard, { headers: { "sec-fetch-site": "same-origin", "x-studio": "1" } }).passed);
  assert.ok(
    run(guard, { headers: { origin: "http://localhost:8787", "content-type": "application/json" } })
      .passed,
  );
  assert.ok(run(guard, { method: "GET", path: "/api/gallery" }).passed);
});

test("a bodyless POST from another website is refused (the old gallery wipe)", () => {
  const result = run(guard, {
    headers: { "sec-fetch-site": "cross-site", origin: "https://evil.example" },
  });
  assert.equal(result.passed, false);
  assert.equal(result.status, 403);
  assert.equal(result.body?.reason, "origin");
  // Old browsers without Sec-Fetch-Site still send an Origin that does not match.
  assert.equal(
    run(guard, { headers: { origin: "https://evil.example", "x-studio": "1" } }).passed,
    false,
  );
  assert.equal(run(guard, { headers: { origin: "null", "x-studio": "1" } }).passed, false);
  // Another app on localhost is same-site, not same-origin.
  assert.equal(
    run(guard, { headers: { "sec-fetch-site": "same-site", "x-studio": "1" } }).passed,
    false,
  );
});

test("a same-origin request still needs the header or JSON, which only the studio sends", () => {
  const result = run(guard, {
    headers: { "sec-fetch-site": "same-origin", "content-type": "text/plain" },
  });
  assert.equal(result.passed, false);
  assert.equal(result.body?.reason, "header");
  // curl and scripts: no browser headers at all, the studio header is enough.
  assert.ok(run(guard, { headers: { "x-studio": "1" } }).passed);
});

test("other sites cannot read or embed /api and /comfy either", () => {
  assert.equal(
    run(guard, { method: "GET", path: "/comfy/view", headers: { "sec-fetch-site": "cross-site" } })
      .passed,
    false,
  );
  // The page itself is not guarded; only the API is.
  assert.ok(
    run(guard, {
      method: "GET",
      path: "/",
      headers: { "sec-fetch-site": "cross-site", host: "evil.example" },
    }).passed,
  );
});

test("DNS rebinding: a request naming another host is refused before anything runs", () => {
  const result = run(guard, {
    method: "GET",
    path: "/api/gallery",
    headers: { host: "rebind.evil.example:8787" },
  });
  assert.equal(result.passed, false);
  assert.equal(result.body?.reason, "host");
  assert.equal(
    run(guard, { method: "GET", path: "/api/gallery", headers: { host: "" } }).passed,
    false,
  );
});

test("hosts: loopback always, the machine's own addresses only when listening on the network, allowed names when configured", () => {
  for (const host of [
    "localhost:8787",
    "127.0.0.1:8787",
    "[::1]:8787",
    "LOCALHOST.:5173",
    "app.localhost",
  ])
    assert.ok(hostAllowed(host), host);
  const networkAddress = Object.values(os.networkInterfaces())
    .flat()
    .find((entry) => entry && !entry.internal && entry.family === "IPv4")?.address;
  if (networkAddress) {
    assert.equal(hostAllowed(`${networkAddress}:8787`), false);
    assert.ok(hostAllowed(`${networkAddress}:8787`, { network: true }));
  }
  assert.equal(hostAllowed("192.0.2.77:8787", { network: true }), false);
  process.env.STUDIO_ALLOWED_HOSTS = "studio.home.arpa, https://other.lan/";
  try {
    assert.ok(hostAllowed("studio.home.arpa"));
    assert.ok(hostAllowed("other.lan:8787"));
    assert.ok(
      run(networkGuard, {
        method: "GET",
        path: "/api/gallery",
        headers: { host: "studio.home.arpa:8788" },
      }).passed,
    );
  } finally {
    delete process.env.STUDIO_ALLOWED_HOSTS;
  }
  assert.equal(hostnameOf("[fe80::1]:8787"), "fe80::1");
});

test("a request through a proxy is never this computer", () => {
  const local = { socket: { remoteAddress: "127.0.0.1" }, headers: {} };
  assert.equal(classifyClient(local).thisComputer, true);
  for (const header of ["x-forwarded-for", "forwarded", "x-real-ip", "via"]) {
    const proxied = classifyClient({
      socket: { remoteAddress: "::ffff:127.0.0.1" },
      headers: { [header]: "203.0.113.9" },
    });
    assert.equal(proxied.thisComputer, false, header);
    assert.equal(proxied.proxied, true);
  }
});

test("another device is never this computer", () => {
  const phone = { socket: { remoteAddress: "::ffff:192.168.1.40" }, headers: {} };
  assert.deepEqual(classifyClient(phone), {
    address: "192.168.1.40",
    proxied: false,
    thisComputer: false,
  });
});

test("only the sign-in provider's top-level return navigation crosses sites, and capitals change nothing", () => {
  assert.ok(
    run(guard, {
      method: "GET",
      path: "/api/accounts/oidc/callback",
      headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" },
    }).passed,
  );
  assert.equal(
    run(guard, {
      method: "GET",
      path: "/api/accounts/oidc/callback",
      headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors" },
    }).passed,
    false,
  );
  assert.equal(
    run(guard, {
      method: "POST",
      path: "/api/accounts/oidc/callback",
      headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" },
    }).passed,
    false,
  );
  assert.equal(
    run(guard, {
      method: "GET",
      path: "/api/accounts/oidc/start",
      headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" },
    }).passed,
    false,
  );
  assert.equal(
    run(guard, { method: "GET", path: "/API/paths", headers: { host: "evil.example" } }).passed,
    false,
  );
  assert.equal(
    run(guard, {
      method: "POST",
      path: "/API/queue/cancel-all",
      headers: { "sec-fetch-site": "cross-site", "content-type": "text/plain" },
    }).passed,
    false,
  );
});
