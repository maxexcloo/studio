package radiance

import (
	"slices"
	"strings"
	"unicode"
)

var (
	// CloudImageModels and CloudVideoModels are how the IDs of well-known cloud image and video models start.
	CloudImageModels = []string{
		"dall-e", "gpt-image", "imagen", "flux", "ideogram", "recraft", "midjourney",
		"sd3", "sdxl", "stable-diffusion", "seedream", "qwen-image", "nano-banana",
		"gpt-4o-image", "hidream", "aura-flow", "playground-v",
	}
	CloudVideoModels = []string{
		"sora", "veo", "kling", "runway", "luma", "ray-2", "minimax-video", "hailuo",
		"wan-", "wan2", "seedance", "pika", "gen-3", "gen-4", "vidu", "cogvideo",
		"hunyuan-video", "ltx-video", "mochi",
	}
)

// CloudFamilyOf is the family a cloud generation model's ID names, which its prompting guide may be
// filed under: CloudFamily for Grok Imagine's, else its well-known name ("gpt-image", "flux", "sora")
// or its ID without its version.
func CloudFamilyOf(id string) string {
	// A gateway may name a maker before the model, which isn't its family, and a variant after it, as in
	// fal-ai/veo3/fast.
	segments := strings.Split(strings.ToLower(strings.TrimPrefix(id, "cloud/")), "/")
	if len(segments) > 1 {
		segments = segments[1:]
	}
	known := slices.Concat([]string{CloudFamily}, CloudImageModels, CloudVideoModels)
	for _, next := range []func(rune) bool{
		func(r rune) bool { return strings.ContainsRune("-_.", r) },
		// A version may follow the name directly, as in veo3.
		unicode.IsDigit,
	} {
		for _, segment := range slices.Backward(segments) {
			for _, p := range known {
				stem := strings.TrimSuffix(p, "-")
				rest, ok := strings.CutPrefix(segment, stem)
				if ok && (rest == "" || next(rune(rest[0]))) {
					return stem
				}
			}
		}
	}
	base := segments[len(segments)-1]
	// Strip trailing version segments (digits/dots) for generic model IDs.
	parts := strings.Split(base, "-")
	for len(parts) > 1 {
		last := parts[len(parts)-1]
		if last != "" && (unicode.IsDigit(rune(last[0])) || last == "pro" || last == "lite" || last == "fast" || last == "mini" || last == "turbo" || last == "preview") {
			parts = parts[:len(parts)-1]
			continue
		}
		break
	}
	return strings.Join(parts, "-")
}
