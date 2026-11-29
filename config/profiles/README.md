# Sample Profiles

These sample profiles seed a data folder that has never held a profile ([startup seeding](../../backend/profile/seed.js)); Studio owns them in its data directory from then on. To add one later, import its JSON in **Library › Profiles**. Each worker still needs the model files and custom nodes its profile uses.

A Studio profile has a `studio` block that maps graph inputs to the composer's controls. For a profile that runs on ComfyUI, use the nodes from its API workflow export.

```json
{
  "studio": {
    "id": "my-workflow",
    "name": "My Workflow",
    "kind": "image",
    "controls": {
      "prompt": { "node": "4", "input": "text" },
      "negative": { "node": "5", "input": "text" },
      "width": { "node": "6", "input": "width" },
      "height": { "node": "6", "input": "height" },
      "steps": { "node": "7", "input": "steps" },
      "cfg": { "node": "7", "input": "cfg" },
      "sampler": { "node": "7", "input": "sampler_name" },
      "scheduler": { "node": "7", "input": "scheduler" },
      "seed": { "node": "7", "input": "seed" }
    }
  },
  "4": {
    "class_type": "CLIPTextEncode",
    "inputs": {}
  }
}
```

Mark a workflow that makes uncensored content with `"uncensored": true` in its `studio` block. Groups without the Uncensored Models feature (such as the built-in User group) never offer it; administrators always can.

Only mapped controls are changed by Studio. Everything else stays exactly as it was in the exported ComfyUI API workflow.

The controls it can map are `prompt`, `negative`, `seed`, `steps`, `cfg`, `sampler`, `scheduler`, `denoise`, `width`, `height`, `count` (batch size), `frames`, `fps` and `startImage`, plus the loader choices `model`, `textEncoder`, `vae`, `clipType` and `weightDtype`. Each points at one input on one node. A second sampler or prompt encoder keeps its saved values unless you feed both from one node (a core `PrimitiveInt` or `PrimitiveString`) and map that.

Review an imported profile in **Library › Models** before saving. Use Connections
to edit mappings and Advanced JSON to edit the graph or declarations. AI-drafted
definitions require approval.

Smart upscale supports imported workflows too. Inpainting is available to image
profiles that accept a reference or start image and save with `SaveImage`. Set
`"inpaint": false` in `capabilities` to hide the brush.

## Radiance & ComfyUI

A profile can run one model on Radiance or ComfyUI. Its `studio` block holds the shared fields, the backend it runs on and each backend's own block, whose fields replace the shared ones of the same name:

```json
{
  "studio": {
    "id": "image-krea2-turbo-fast",
    "name": "Krea 2 Turbo · Fast · 8 Steps",
    "kind": "image",
    "family": "krea2",
    "backend": "radiance",
    "backends": {
      "comfyui": { "graph": {}, "controls": {}, "mediaInputs": [], "defaults": {} },
      "radiance": { "graph": {}, "controls": {}, "loraStack": {}, "defaults": {} }
    }
  }
}
```

## Image-to-Image Inputs

Declare image editing explicitly rather than relying only on a `LoadImage`
node:

```json
{
  "studio": {
    "capabilities": { "imageToImage": true },
    "mediaInputs": [
      {
        "id": "reference",
        "kind": "image",
        "label": "Reference image",
        "required": true,
        "min": 1,
        "max": 1,
        "control": { "node": "369", "input": "image" }
      }
    ],
    "promptComposition": {
      "prefix": "Edit: ",
      "suffix": "Keep everything else the same.",
      "policy": "preserve-source-v1",
      "version": 1
    }
  }
}
```

The user prompt stays unchanged in gallery history. Prefix and suffix text are
applied only to the graph input. Existing workflows with `controls.startImage`
are automatically exposed as an optional single-image media input.

Each custom mapping writes one image filename and accepts one reference. Declare
separate mapped inputs for multiple images. The picker groups slots linked by
`follows` when their roles match, fills their declared capacity and preserves
explicit slot IDs when references are reordered.

### Krea 2 Instruction Editing

Use Radiance 2.3.0 or later with a separately configured [edit-enabled Krea 2 Raw model](https://codeberg.org/StillDeadcode/radiance/src/tag/v2.3.0/docs/KREA_EDIT.md).
In Advanced JSON, set `family` to `krea2` and set the `RadianceImageGenerate`
node's `model` to the configured model ID. Set `imageToImage` and `startImage`
to `true` in `capabilities` and map one required reference to `images.image_1`.
If Radiance serves the model with `image-gen-max-refs: 2`, map a second slot
to `images.image_2`. Set those node inputs to empty strings. The node's
optional `ref_boost` sets reference fidelity and defaults to 1.

For a one-lane fleet entry, keep the node's `count` at 1 and leave its Count
control unmapped. Studio splits larger Counts into single-image runs.

Write an instruction describing what to change. Masks and denoise strength
are unavailable for this edit operation. Studio's **Convert to Radiance**
action makes a text-to-image model. Keep the ComfyUI profile for denoise-based
image-to-image runs.

### Reference Roles

A slot's `role` says where its reference goes (`start`, `end` or a plain
`reference`) or what it guides: `identity`, `layout` (Pose/Layout), `outfit`,
`pose` or `style`. Use Outfit or Pose only where the mapped input guides that
aspect of an edit.
A guiding slot may map the graph input that sets how strongly it guides, such
as an IP-Adapter's `weight` or `StyleModelApply`'s `strength`; the composer then
offers a Strength for it, and MCP `generate` takes `reference_strengths`:

```json
{
  "id": "style",
  "kind": "image",
  "role": "style",
  "control": { "node": "12", "input": "image" },
  "strength": { "node": "15", "input": "strength", "min": 0, "max": 1.5 }
}
```

The graph's saved value is the default; `min` and `max` default to 0 and 2.
Slots without a role or strength are plain references. On an image profile that doesn't
edit with its references, the start slot (else the first) is an img2img start
image unless it guides, and the References sheet says so; its Strength there is
the profile's mapped `denoise`. A character's image goes into an `identity` slot
(such as PuLID's face input), and Studio picks such a profile for a character
alongside the families that edit with references.

## Power LoRA Loader

An API workflow can opt in to Studio's LoRA picker with an existing rgthree Power LoRA Loader:

```json
{
  "studio": {
    "capabilities": { "lora": true },
    "loraStack": {
      "adapter": "rgthree-power-v1",
      "node": "4",
      "max": 8
    }
  }
}
```

The referenced node must be `Power Lora Loader (rgthree)` and already have its model and CLIP wiring connected. Studio replaces only its `lora_` inputs using the selected LoRAs, in sidebar order.

The simpler rgthree stack used by the sample Real Dream edit profile is also
supported:

```json
{
  "studio": {
    "capabilities": { "lora": true },
    "loraStack": {
      "adapter": "rgthree-stack-v1",
      "node": "374",
      "max": 4
    }
  }
}
```

A Radiance node (such as `RadianceImageGenerate`) takes its LoRAs as one JSON
string instead of loader slots:

```json
{
  "studio": {
    "capabilities": { "lora": true },
    "loraStack": {
      "adapter": "radiance-tags-v1",
      "node": "1",
      "max": 4
    }
  }
}
```

Studio sets the node's `loras` input to the enabled LoRAs in stack order, such
as `[{"name":"style.safetensors","strength":0.8}]`, or `[]` when none are
chosen. The prompt text is left as written; Studio sends the LoRAs in the
Radiance request's `loras` field, named without `.safetensors`.
Set the stack's `maxRank` to the Radiance model's configured `max-lora-rank`
to show where Radiance may approximate an adapter in the picker.

Radiance's IQ8R models take no LoRAs, and Noct runs them only on its own bf16
base. For other bases, a stack's `model` names the (bf16) model
a run with LoRAs uses instead, and its `loras` the adapters that model runs
ahead of the request's, such as a speed LoRA the default model has baked in:
`"loraStack": {"adapter": "radiance-tags-v1", "node": "1", "max": 4, "model":
"qwen-image-2.1-bf16", "loras": [{"name": "qwen-image-2.1-lightning-4step.safetensors", "strength": 1}]}`.
A combined profile whose Radiance stack has a `model` keeps its LoRA runs on
Radiance instead of sending them to ComfyUI.
