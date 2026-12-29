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
	if id == CloudFamily || strings.HasPrefix(id, CloudFamily+"-") {
		return CloudFamily
	}
	base := strings.ToLower(strings.TrimPrefix(id, "cloud/"))
	if i := strings.LastIndex(base, "/"); i >= 0 {
		base = base[i+1:]
	}
	for _, p := range append(slices.Clone(CloudImageModels), CloudVideoModels...) {
		stem := strings.TrimSuffix(p, "-")
		if base == stem || strings.HasPrefix(base, stem+"-") || strings.HasPrefix(base, stem+"_") || strings.HasPrefix(base, stem+".") {
			return stem
		}
	}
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
