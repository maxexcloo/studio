import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

const { downloadState, isNetworkError, resumeValidator, setDownloadTransport, startDownload } =
  await import("./downloads.ts");

type DownloadSpec = Parameters<typeof startDownload>[0];

const spec = (file: string, extra: Partial<DownloadSpec> = {}): DownloadSpec => ({
  id: `vae:test:${file}`,
  file,
  folder: "vae",
  label: "Test VAE",
  url: "https://huggingface.co/x/resolve/main/a.safetensors",
  bytes: 10,
  ...extra,
});

async function settle(file: string) {
  for (let i = 0; i < 200; i += 1) {
    const done = downloadState().recent.find((item) => item.file === file);
    if (done) return done;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Download did not finish: ${file}`);
}

afterEach(() => setDownloadTransport(null));

test("network drops are told apart from answers", () => {
  assert.equal(isNetworkError(new TypeError("terminated")), true);
  assert.equal(isNetworkError(Object.assign(new Error("read"), { code: "ECONNRESET" })), true);
  assert.equal(isNetworkError(new Error("Hugging Face answered 500 for a.safetensors.")), false);
});

test("a dropped connection is retried by itself and finishes", async () => {
  let tries = 0;
  setDownloadTransport(async () => {
    tries += 1;
    if (tries === 1) throw new TypeError("terminated");
  });
  startDownload(spec("drop.safetensors"));
  const done = await settle("drop.safetensors");
  assert.equal(done.status, "done");
  assert.equal(tries, 2);
});

test("a gated file stops at once and points to the browser", async () => {
  setDownloadTransport(async (entry, _signal, { finalError }) => {
    throw finalError(`${entry.file} needs a Hugging Face login`, { browser: true });
  });
  startDownload(spec("gated.safetensors"));
  const failed = await settle("gated.safetensors");
  assert.deepEqual([failed.status, failed.retryable, failed.needsBrowser], ["failed", false, true]);
});

test("If-Range uses a strong ETag, else the date, and nothing for notes from before", () => {
  assert.equal(
    resumeValidator({ etag: '"abc"', lastModified: "Mon, 01 Jan 2024 00:00:00 GMT" }),
    '"abc"',
  );
  assert.equal(
    resumeValidator({ etag: 'W/"abc"', lastModified: "Mon, 01 Jan 2024 00:00:00 GMT" }),
    "Mon, 01 Jan 2024 00:00:00 GMT",
  );
  assert.equal(resumeValidator({}), "");
});

test("pickled detector weights can only download to the detector folder", async () => {
  setDownloadTransport(async () => {});
  const detector = spec("face_yolov8m.pt", { folder: "ultralytics_bbox" });
  startDownload(detector);
  assert.equal((await settle(detector.file)).status, "done");
  assert.throws(() => startDownload(spec("other.pt")), /isn't a downloadable model file/);
});

test("a build gone from its address falls back to the next one by itself", async () => {
  setDownloadTransport(async (entry, _signal, { finalError }) => {
    if (entry.file === "gone.safetensors")
      throw finalError(`${entry.file} is no longer at its download address (HTTP 404).`);
  });
  startDownload(spec("gone.safetensors", { alternatives: [spec("next.safetensors")] }));
  const done = await settle("next.safetensors");
  assert.equal(done.status, "done");
  const gone = downloadState().recent.find((item) => item.file === "gone.safetensors");
  assert.ok(gone);
  assert.equal(gone.fellBackTo, "next.safetensors");
  assert.equal("alternatives" in gone, false, "the list stays on the server");
});

test("the build a download falls back to is still checked against its own checksum", async () => {
  const seen: Pick<DownloadSpec, "file" | "sha256">[] = [];
  setDownloadTransport(async (entry, _signal, { finalError }) => {
    seen.push({ file: entry.file, sha256: entry.sha256 });
    if (entry.file === "missing.safetensors")
      throw finalError(`${entry.file} is no longer at its download address (HTTP 404).`);
  });
  const sha = "ab".repeat(32);
  startDownload(
    spec("missing.safetensors", {
      sha256: "cd".repeat(32),
      alternatives: [spec("checked.safetensors", { sha256: sha.toUpperCase() })],
    }),
  );
  await settle("checked.safetensors");
  assert.deepEqual(
    seen.find((item) => item.file === "checked.safetensors"),
    { file: "checked.safetensors", sha256: sha },
  );
});

test("a gated build falls back too, but a full disk does not", async () => {
  setDownloadTransport(async (entry, _signal, { finalError }) => {
    if (entry.file === "gated-build.safetensors")
      throw finalError("needs a login", { browser: true });
    if (entry.file === "full.safetensors") throw finalError("Not enough space");
  });
  startDownload(spec("gated-build.safetensors", { alternatives: [spec("open.safetensors")] }));
  assert.equal((await settle("open.safetensors")).status, "done");
  startDownload(spec("full.safetensors", { alternatives: [spec("other.safetensors")] }));
  const full = await settle("full.safetensors");
  assert.equal(full.status, "failed");
  assert.equal(full.fellBackTo, undefined);
});
