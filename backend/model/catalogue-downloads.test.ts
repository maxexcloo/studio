import assert from "node:assert/strict";
import test from "node:test";

import { catalogueDownload, downloadSource } from "./catalogue-downloads.ts";

test("a catalogue entry carries the other builds of its part, and who publishes each", () => {
  const first = catalogueDownload("encoder:qwen3_4b:0");
  assert.ok(first);
  assert.equal(first.alternatives.length, 1);
  assert.equal(first.alternatives[0].id, "encoder:qwen3_4b:1");
  assert.equal(catalogueDownload("encoder:qwen3_4b:1")!.alternatives.length, 0);
  assert.equal(catalogueDownload("encoder:qwen3_4b:x"), null);
  assert.deepEqual(downloadSource(first.alternatives[0].url), {
    source: "Comfy-Org",
    repo: "Comfy-Org/z_image_turbo",
  });
});

test("the catalogue puts the face detector's pickled weights in the detector folder", () => {
  const detector = catalogueDownload("detector:face_yolov8m:0");
  assert.ok(detector);
  assert.equal(detector.file, "face_yolov8m.pt");
  assert.equal(detector.folder, "ultralytics_bbox");
  assert.equal(detector.label, "Face Detector (YOLOv8m)");
});
