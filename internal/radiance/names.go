package radiance

import (
	"regexp"
	"strings"
	"unicode"
)

// ModelName reads an ID as words, "flux-3-image-klein-iq8r" as "Flux 3 Image Klein IQ8R", for a
// model or adapter the Library has no name for.
func ModelName(id string) string {
	words := strings.FieldsFunc(id, func(r rune) bool { return unicode.IsSpace(r) || strings.ContainsRune("-_/:", r) })
	out := make([]string, 0, len(words))
	for n, word := range words {
		switch brand, known := modelBrands[strings.ToLower(word)]; {
		case known:
			out = append(out, brand)
		case scale.MatchString(word):
			out = append(out, word[:len(word)-1]+"×")
		case qwenVersion.MatchString(word):
			out = append(out, "Qwen "+word[len("qwen"):])
		case quantisation.MatchString(word):
			out = append(out, "("+strings.ToUpper(word)+")")
		case strings.EqualFold(word, "step") && n > 0 && isNumber(words[n-1]):
			// "8-step" reads as one word, "8-Step".
			out[len(out)-1] += "-Step"
		case len(word) <= 5 && strings.ContainsFunc(word, unicode.IsDigit) && strings.ContainsFunc(word, unicode.IsLetter):
			out = append(out, strings.ToUpper(word))
		default:
			out = append(out, strings.ToUpper(word[:1])+word[1:])
		}
	}
	return strings.Join(out, " ")
}

// qwenVersion is a Qwen generation run into its name, "qwen3.5"; quantisation is a weight format
// such as "iq8r", shown apart from the name.
var (
	qwenVersion  = regexp.MustCompile(`(?i)^qwen\d+(\.\d+)*$`)
	quantisation = regexp.MustCompile(`(?i)^iq\d+[a-z]*$`)
	// scale is an upscaler's factor, "4x", which reads "4×".
	scale = regexp.MustCompile(`(?i)^\d+x$`)
)

// modelBrands are names in model IDs that capitalising can't spell.
var modelBrands = map[string]string{"dat": "DAT", "esrgan": "ESRGAN", "fasth3": "FastH3", "flashvsr": "FlashVSR", "hq": "HQ",
	"imagesr": "ImageSR", "kromafine": "KromaFine", "realplksr": "RealPLKSR", "seedvr2": "SeedVR2", "ultrasharp": "UltraSharp", "vsr": "VSR"}

func isNumber(word string) bool {
	return word != "" && !strings.ContainsFunc(word, func(r rune) bool { return !unicode.IsDigit(r) })
}

// cloudBrands are the brands cloud chat model IDs can't spell.
var cloudBrands = map[string]string{"deepseek": "DeepSeek", "glm": "GLM", "mimo": "MiMo"}

// CloudModelName is a cloud chat model as people read it: "cloud/glm-flash" reads "GLM Flash".
// Pickers list it under Cloud, so its name doesn't repeat that.
func CloudModelName(id string) string {
	words := strings.Split(strings.TrimPrefix(id, "cloud/"), "-")
	for n, word := range words {
		if brand, ok := cloudBrands[word]; ok {
			words[n] = brand
		}
	}
	return ModelName(strings.Join(words, " "))
}

// GatewayModel is the ID the cloud gateway knows a cloud chat model by: a cloud/ alias as written,
// and a provider's model, which Studio names "cloud/<provider>/<model>", without Studio's prefix.
func GatewayModel(id string) string {
	if rest := strings.TrimPrefix(id, "cloud/"); strings.Contains(rest, "/") {
		return rest
	}
	return id
}

// CloudProvider is the gateway provider serving a cloud chat model, "cloud" for its aliases.
func CloudProvider(id string) string {
	provider, _, _ := strings.Cut(GatewayModel(id), "/")
	return provider
}
