import fs from "node:fs";
import os from "node:os";

import type { ServiceEndpoint } from "../../shared/services.ts";

/**
 * What a bug report needs to know about this setup: Studio, Node.js, the
 * system, ComfyUI and the GPU. Nothing personal: no prompts, images, file or
 * folder names, and no addresses (only whether ComfyUI runs on this computer).
 */

/** A readable name for this system, with its version where the system says it. */
export function systemName({
  platform = process.platform,
  release = os.release(),
  readFile = (file) => fs.readFileSync(file, "utf8"),
}: { platform?: string; release?: string; readFile?: (file: string) => string } = {}) {
  if (platform === "linux") {
    try {
      const pretty = readFile("/etc/os-release").match(/^PRETTY_NAME="?([^"\n]+)"?/m)?.[1];
      if (pretty) return `${pretty} (Linux ${release})`;
    } catch {
      // No os-release (a container, an unusual distribution).
    }
    return `Linux ${release}`;
  }
  return `${platform} ${release}`;
}

const gigabytes = (bytes: number) =>
  Number(bytes) > 0 ? `${(Number(bytes) / 1024 ** 3).toFixed(1)} GB` : "";

type ComfyStats = {
  system?: { comfyui_version?: unknown; python_version?: unknown; pytorch_version?: unknown };
  devices?: { name?: unknown; type?: unknown; vram_total?: unknown; vram_free?: unknown }[];
};

/**
 * The facts, as data. `stats` is ComfyUI's /system_stats, or null when it
 * did not answer; `comfyBusy` when it took the connection but answered too late.
 */
export function diagnostics({
  version = "",
  stats = null,
  comfyBusy = false,
  comfyLocal = true,
  comfyState,
  radiance = [],
  platform = process.platform,
  arch = process.arch,
}: {
  version?: string;
  stats?: ComfyStats | null;
  comfyBusy?: boolean;
  comfyLocal?: boolean;
  comfyState?: "absent" | "parked";
  radiance?: ServiceEndpoint["state"][];
  platform?: string;
  arch?: string;
} = {}) {
  const system = stats?.system || {};
  const devices = Array.isArray(stats?.devices) ? stats.devices : [];
  return {
    studio: { version },
    node: process.versions.node,
    system: { name: systemName({ platform }), platform, arch, memoryBytes: os.totalmem() },
    ...(radiance.length ? { radiance } : {}),
    comfy: stats
      ? {
          reachable: true as const,
          local: Boolean(comfyLocal),
          version: String(system.comfyui_version || ""),
          python: String(system.python_version || "").split(" ")[0],
          pytorch: String(system.pytorch_version || ""),
          devices: devices.map((device) => ({
            name: String(device.name || ""),
            type: String(device.type || ""),
            vramBytes: Number(device.vram_total) || 0,
            vramFreeBytes: Number(device.vram_free) || 0,
          })),
        }
      : {
          reachable: false as const,
          busy: Boolean(comfyBusy),
          local: Boolean(comfyLocal),
          ...(comfyState ? { state: comfyState } : {}),
        },
  };
}

/** The same facts as lines of text, ready to paste into an issue. */
export function diagnosticsText(report: ReturnType<typeof diagnostics>) {
  const { studio, node, system, comfy, radiance } = report;
  const lines = [
    `Studio ${studio.version || "development"}`,
    `Node.js ${node}`,
    `System: ${system.name}, ${system.arch}${system.memoryBytes ? `, ${gigabytes(system.memoryBytes)} RAM` : ""}`,
  ];
  for (const state of radiance || [])
    lines.push(`Radiance: ${state === "parked" ? "stopped on purpose" : state}`);
  if (!comfy.reachable) {
    if (comfy.state === "parked") lines.push("ComfyUI: stopped on purpose");
    if (comfy.state) return lines.join("\n");
    const where = comfy.local ? "on this computer" : "on another computer";
    lines.push(
      comfy.busy
        ? `ComfyUI: busy, no answer within 10 s (${where})`
        : `ComfyUI: not answering (${where})`,
    );
    return lines.join("\n");
  }
  const runtime = [
    comfy.python && `Python ${comfy.python}`,
    comfy.pytorch && `PyTorch ${comfy.pytorch}`,
  ]
    .filter(Boolean)
    .join(", ");
  lines.push(
    `ComfyUI ${comfy.version || "(unknown version)"}, ${comfy.local ? "on this computer" : "on another computer"}${runtime ? `; ${runtime}` : ""}`,
  );
  if (!comfy.devices.length) lines.push("GPU: none reported");
  for (const device of comfy.devices) {
    const memory = device.vramBytes
      ? `, ${gigabytes(device.vramBytes)} VRAM${device.vramFreeBytes ? ` (${gigabytes(device.vramFreeBytes)} free)` : ""}`
      : "";
    lines.push(
      `GPU: ${device.name || "unnamed"}${device.type ? ` [${device.type}]` : ""}${memory}`,
    );
  }
  return lines.join("\n");
}
