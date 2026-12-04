/**
 * Turns a ComfyUI failure into something a person can act on: a short
 * headline, a plain hint for the errors people actually hit, and the full
 * detail (node, exception, traceback) kept for copying into a bug report.
 */

type FailureHint = {
  test: RegExp;
  title: string;
  hint: string | ((text: string) => string);
  transient?: boolean;
  verbatim?: RegExp;
};

type FailureInput = {
  message?: unknown;
  friendly?: string;
  nodeType?: string;
  nodeId?: string | number;
  exceptionType?: string;
  traceback?: unknown;
  learned?: string;
  noOutput?: boolean;
};

const hints: FailureHint[] = [
  {
    test: /header is too large|incomplete metadata|MetadataIncompleteBuffer|invalid header|Error while deserializing header/i,
    title: "A model file is damaged or incomplete",
    hint: "A download may have stopped early, or saved a web page instead of the model. Delete the file and download it again.",
  },
  {
    // Radiance refuses a LoRA made for another model; its own sentence names the LoRA and the model, so it shows as is.
    test: /loras:\s*none of the adapters'? modules is a module of this model/i,
    title: "A LoRA doesn't fit this model",
    hint: "Take that LoRA off, or pick a LoRA made for this model's family.",
    verbatim: /loras:\s*none of the adapters'? modules is a module of this model[^\n]*/i,
  },
  {
    test: /Radiance:.*(?:startup failed with out of memory|cannot be pinned)/i,
    title: "Radiance ran out of memory loading the model",
    hint: "Choose another model or ask an administrator to check the worker's available memory.",
    transient: true,
  },
  {
    test: /out of memory|OutOfMemoryError|Allocation on device/i,
    title: "The GPU ran out of memory",
    hint: "Free GPU memory and try again, or use a smaller size, fewer images per run, or a lighter model.",
    transient: true,
  },
  {
    test: /Value not in list/i,
    title: "ComfyUI can't find a file this run uses",
    hint: "A model, LoRA, text encoder or VAE picked here isn't in ComfyUI's folders. Rescan models, or pick another one.",
  },
  {
    // normalizeComfyError lists each rejected node as "Type (input): reason".
    test: /Prompt outputs failed validation|Prompt validation failed/i,
    title: "A workflow input was missing or invalid",
    hint: (text) => {
      const [, node, input] =
        text.match(/validation(?: failed)?:\s*([\w.-]+)(?: \(([\w.-]+)\))?:/i) || [];
      const where = node ? `the ${node} node's ${input ? `${input} input` : "inputs"}` : "an input";
      return `ComfyUI rejected ${where} before running. A reference, file or value it needs is missing or invalid; check it and try again.`;
    },
  },
  {
    test: /mat1 and mat2 shapes cannot be multiplied|size mismatch|shape .* is invalid for input|Error\(s\) in loading state_dict/i,
    title: "A part doesn't match the model",
    hint: "The text encoder, VAE or a LoRA is made for a different model family. Check the picks in Advanced and the active LoRAs.",
  },
  {
    test: /No such file or directory|FileNotFoundError|could not find/i,
    title: "A file went missing",
    hint: "A file this run needs was moved or deleted. Rescan models and try again.",
  },
  {
    // ComfyUI-GGUF refuses architectures it doesn't know yet (Krea 2, MiniMax H3, Qwen-Image 2.1 in Sept 2026).
    test: /Unexpected (?:text model )?architecture type in GGUF file|This model is not currently supported/i,
    title: "ComfyUI-GGUF can't load this model yet",
    hint: "The installed ComfyUI-GGUF doesn't support this model type yet. Update ComfyUI-GGUF, or use the model's safetensors version.",
  },
  {
    test: /Node .* does not exist|missing_node_type|Cannot execute because a node is missing|The custom node may not be installed/i,
    title: "A node is missing in ComfyUI",
    hint: "The workflow uses a custom node ComfyUI doesn't have. Install it, restart ComfyUI, and try again.",
  },
  {
    test: /no longer has this run/i,
    title: "ComfyUI dropped this run",
    hint: "It's no longer in ComfyUI's queue or history. Generate again once ComfyUI is running.",
    transient: true,
  },
  {
    test: /Radiance: image connection failed/i,
    title: "Lost the connection to Radiance",
    hint: "Studio did not receive the image. Check that Radiance is running, then try again.",
    transient: true,
  },
  {
    test: /ECONNREFUSED|fetch failed|socket hang up|ETIMEDOUT|TimeoutError|aborted due to timeout|stopped answering/i,
    title: "Lost the connection to the worker",
    hint: "The worker stopped responding mid-run. Check that it's running, then try again.",
    transient: true,
  },
];

const noOutputTitle = "No image was saved";
const learnedTitle = "Needs a separate part";
const genericTitle = "Generation failed";

/** Failure headlines documented under Troubleshooting in CONFIGURATION.md. */
export const failureTitles = [
  ...hints.map((item) => item.title),
  noOutputTitle,
  learnedTitle,
  genericTitle,
];

/** Which part a loader node reads, so a broken file can be named by what it is. */
const parts = [
  [/^VAELoader/i, "VAE"],
  [
    /^(CLIPLoader|DualCLIPLoader|TripleCLIPLoader|QuadrupleCLIPLoader|CLIPVisionLoader)/i,
    "text encoder",
  ],
  [/^Lora/i, "LoRA"],
  [/^(UNETLoader|UnetLoaderGGUF|DiffusionModelLoader)/i, "model"],
  [/^(CheckpointLoader|ImageOnlyCheckpointLoader)/i, "checkpoint"],
  [/^UpscaleModelLoader/i, "upscale model"],
  [/^ControlNetLoader/i, "ControlNet"],
] as const;

function partOf(nodeType: string) {
  return parts.find(([test]) => test.test(nodeType))?.[1] || "";
}

/** The model file an error names, as just its file name. */
function fileIn(text: string) {
  const match = String(text || "").match(
    /([^\\/\s"'`:]+\.(?:safetensors|sft|ckpt|pt|pth|bin|gguf))\b/i,
  );
  return match ? match[1] : "";
}

/** The first line that says something, without Python's "Exception:" noise. */
function headline(text: string) {
  const line =
    String(text || "")
      .split(/\r?\n/)
      .map((item) => item.trim())
      .find(Boolean) || "";
  return line.replace(/^(\w+(Error|Exception)):\s*/, "").slice(0, 240);
}

/**
 * `message` is ComfyUI's own text, kept whole as `detail`; `friendly`, when
 * given, is the plain version shown instead of its first line. `permanent`
 * marks a failure running it again won't change: a known problem with its
 * files, parts or nodes, not a dropped connection or a full GPU (`transient`).
 */
export function describeFailure({
  message = "",
  friendly = "",
  nodeType = "",
  nodeId = "",
  exceptionType = "",
  traceback = [],
  learned = "",
  noOutput = false,
}: FailureInput = {}) {
  const raw = String(message || "ComfyUI execution failed");
  if (noOutput) {
    return {
      title: noOutputTitle,
      summary: raw,
      hint: "The run ended without an image to show. The workflow may end in a preview node instead of Save Image, or ComfyUI skipped a step. Run it once in ComfyUI to see what it does.",
      nodeType: "",
      nodeId: "",
      exceptionType: "",
      detail: raw,
      traceback: "",
      at: Date.now(),
    };
  }
  const match = hints.find((item) => item.test.test(`${exceptionType} ${raw}`));
  const trace = (Array.isArray(traceback) ? traceback.join("") : String(traceback || ""))
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-40)
    .join("\n");
  const damaged = !learned && match === hints[0];
  const part = partOf(nodeType);
  const file = fileIn(`${raw}\n${trace}`);
  return {
    title: learned
      ? learnedTitle
      : damaged && part
        ? `The ${part} file is damaged`
        : match?.title || genericTitle,
    summary:
      learned ||
      (damaged
        ? `${file || "A model file"} couldn't be read. It may not have finished downloading.`
        : match?.verbatim
          ? (`${raw}\n${trace}`.match(match.verbatim)?.[0] || headline(raw)).trim().slice(0, 400)
          : headline(friendly || raw)) ||
      "ComfyUI execution failed",
    hint: learned
      ? ""
      : typeof match?.hint === "function"
        ? match.hint(friendly || raw)
        : match?.hint || "",
    permanent: Boolean(learned || (match && !match.transient)),
    nodeType: String(nodeType || ""),
    nodeId: String(nodeId || ""),
    file,
    exceptionType: String(exceptionType || ""),
    detail: raw.slice(0, 4000),
    traceback: trace.slice(0, 8000),
    at: Date.now(),
  };
}
