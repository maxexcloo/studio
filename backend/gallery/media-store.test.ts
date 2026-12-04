import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// A stand-in ComfyUI worker: /view serves outputs; the Studio worker node records deletes.
const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const deletes: {
  token?: string | string[];
  files: { type: string; subfolder: string; filename: string }[];
}[] = [];
const served = [];
const comfy = http.createServer((req, res) => {
  const url = new URL(req.url!, "http://comfy.test");
  if (url.pathname === "/view") {
    served.push(url.searchParams.toString());
    if (url.searchParams.get("filename") === "missing.png") {
      res.writeHead(404).end("gone");
      return;
    }
    res.writeHead(200, { "content-type": "image/png" }).end(png);
    return;
  }
  if (url.pathname === "/studio/worker/delete" && req.method === "POST") {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      deletes.push({ token: req.headers["x-studio-worker-token"], files: JSON.parse(body).files });
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ ok: true, deleted: JSON.parse(body).files.length }));
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise<void>((resolve) => comfy.listen(0, "127.0.0.1", resolve));

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "studio-media-"));
process.env.STUDIO_DATA_DIR = temporary;
process.env.STUDIO_WORKER_TOKEN = "worker-secret";
process.env.STUDIO_WORKERS = JSON.stringify([
  {
    id: "primary",
    url: `http://127.0.0.1:${(comfy.address() as AddressInfo).port}`,
    capabilities: ["image", "video", "upscale", "models"],
  },
]);
const media = await import("./media-store.ts");
const paths = await import("../persistence/media-paths.ts");
const { runtimeDatabase } = await import("../persistence/runtime.ts");
const { dataDir } = await import("../persistence/data-dir.ts");
const { localOutputFile } = await import("../comfy/comfy.ts");
const { hasExistingOutputFile } = await import("./files.ts");
const store = await import("./store.ts");
const { accountOutputSubfolder } = await import("../account/account-ownership.ts");
test.after(() => {
  comfy.close();
  fs.rmSync(temporary, { recursive: true, force: true });
});

const comfyOutput = (filename: string, subfolder = "studio") => ({
  type: "image",
  url: `/comfy/view?${new URLSearchParams({ filename, subfolder, type: "output" })}`,
  filename,
});

test("finished outputs move into the owner's Studio media folder and leave ComfyUI", async () => {
  const { results, comfyFiles } = await media.ingestRunResults(
    "primary",
    [
      {
        output: comfyOutput("image_00001_.png", "studio/accounts/x"),
        upscale: comfyOutput("upscale_00001_.png", "studio/accounts/x"),
      },
      { output: comfyOutput("missing.png") },
    ],
    "account-a",
  );
  const moved = paths.mediaParams(results[0].output.url);
  assert.ok(moved);
  assert.equal(moved.subfolder, accountOutputSubfolder("account-a"));
  assert.match(moved.filename, /-image_00001_\.png$/);
  assert.deepEqual(
    fs.readFileSync(localOutputFile(moved.filename, moved.subfolder, "media")!),
    png,
  );
  assert.ok(paths.isMediaUrl(results[0].upscale!.url));
  assert.ok("thumbnailUrl" in results[0].output);
  assert.match(results[0].output.thumbnailUrl, /^\/comfy\/thumb\?.*type=media/);
  // A fetch failure keeps ComfyUI's copy and address, so nothing is lost.
  assert.equal(results[1].output.url, comfyOutput("missing.png").url);
  assert.deepEqual(
    comfyFiles.map((file) => file.filename),
    ["image_00001_.png", "upscale_00001_.png"],
  );

  await media.removeComfyFiles("primary", [
    ...comfyFiles,
    ...media.temporaryInputFiles({
      referenceAssets: [
        { temporary: true, comfyName: "studio/ref-1.png" },
        { comfyName: "shared.png" },
      ],
    }),
  ]);
  assert.equal(deletes.at(-1)!.token, "worker-secret");
  assert.deepEqual(
    deletes.at(-1)!.files.map((file) => [file.type, file.subfolder, file.filename]),
    [
      ["output", "studio/accounts/x", "image_00001_.png"],
      ["output", "studio/accounts/x", "upscale_00001_.png"],
      ["input", "studio", "ref-1.png"],
    ],
  );
});

test("media files are visible, deletable and confined to the media folder", async () => {
  const { results } = await media.ingestRunResults(
    "primary",
    [{ output: comfyOutput("image_00002_.png"), upscale: comfyOutput("upscale_00002_.png") }],
    "",
  );
  const item = {
    ...results[0].output,
    id: results[0].output.url,
    status: "done",
    jobId: "job-media",
    index: 0,
    upscale: results[0].upscale,
    upscaleActive: false,
  };
  assert.equal(paths.mediaParams(item.url)!.subfolder, "studio");
  assert.equal(hasExistingOutputFile(item), true);
  assert.equal(store.deleteGalleryFiles([item]).deleted, 2);
  for (const url of [item.url, item.upscale!.url]) {
    const { filename, subfolder } = paths.mediaParams(url)!;
    assert.equal(paths.mediaFile(filename, subfolder), null);
  }
  for (const [filename, subfolder] of [
    ["../escape.png", ""],
    ["a.png", "../../.."],
    ["a.png", ".studio-trash"],
    ["notes.txt", ""],
  ]) {
    assert.equal(paths.mediaPath(filename, subfolder), null, `${subfolder}/${filename}`);
  }
});

test("recovered history records move into media and keep their titles", async () => {
  const record = {
    ...comfyOutput("image_00003_.png"),
    id: comfyOutput("image_00003_.png").url,
    filename: "A quiet harbour",
    ownerId: "account-b",
    jobId: "j",
    index: 0,
    status: "done",
  };
  const { records, comfyFiles } = await media.ingestRecords("primary", [record]);
  assert.equal(records[0].filename, "A quiet harbour");
  assert.equal(records[0].id, records[0].url);
  assert.equal(paths.mediaParams(records[0].url)!.subfolder, accountOutputSubfolder("account-b"));
  assert.equal(comfyFiles.length, 1);
});

test("ingested runs are remembered across restarts so recovery never imports them twice", async () => {
  media.noteIngested(["job-remembered"]);
  media.noteIngested(["job-remembered"]);
  assert.deepEqual(
    runtimeDatabase(dataDir)
      .prepare("SELECT job_id FROM studio_ingested_jobs")
      .all()
      .map((row) => row.job_id),
    ["job-remembered"],
  );
});
