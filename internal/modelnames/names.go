// Package modelnames is what a model's name says: how people read its ID, whether it is the cloud's and what
// its gateway calls it, its family, and which base models a LoRA made for another suits. For a cloud image or
// video model, whose gateway lists little but its ID, that includes what its family takes (cloud_models.json).
//
// It asks no Radiance or gateway. What a card says of a model stays with radiance, a model's records with
// Library, and which model does a job with what chooses it.
package modelnames

import (
	"context"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// FromID reads an ID as words, "flux-3-image-klein-iq8r" as "Flux 3 Image Klein IQ8R", for a
// model or adapter the Library has no name for.
func FromID(id string) string {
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
			r, size := utf8.DecodeRuneInString(word)
			out = append(out, string(unicode.ToUpper(r))+word[size:])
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

// modelBrands are names in model and gateway provider IDs that capitalising can't spell.
var modelBrands = map[string]string{"dat": "DAT", "deepseek": "DeepSeek", "esrgan": "ESRGAN", "fasth3": "FastH3", "flashvsr": "FlashVSR",
	"glm": "GLM", "gpt": "GPT", "hq": "HQ", "imagesr": "ImageSR", "kromafine": "KromaFine", "mimo": "MiMo", "minimax": "MiniMax",
	"openai": "OpenAI", "opencode": "OpenCode", "openrouter": "OpenRouter", "realplksr": "RealPLKSR", "sdxl": "SDXL", "seedvr2": "SeedVR2",
	"ultrasharp": "UltraSharp", "vsr": "VSR"}

func isNumber(word string) bool {
	return word != "" && !strings.ContainsFunc(word, func(r rune) bool { return !unicode.IsDigit(r) })
}

// Of names a model from its ID alone, everywhere Studio shows one: as its Library record
// does, else its card, else its ID or file name read as words, as one that is gone or the cloud's is.
func Of(ctx context.Context, db *models.Store, id string) string {
	if name := db.LibraryName(ctx, "model", id); name != id {
		return name
	}
	return FromCloudID(strings.TrimSuffix(id, ".safetensors"))
}

// Namer resolves model IDs to display names from one bulk read of library_names.
func Namer(ctx context.Context, db *models.Store) func(string) string {
	names := db.LibraryNames(ctx, "model")
	return func(id string) string {
		if name, ok := names[id]; ok && name != "" {
			return name
		}
		return FromCloudID(strings.TrimSuffix(id, ".safetensors"))
	}
}

// ShownHistory is a prompt's history as people read it, its models by name.
func ShownHistory(ctx context.Context, db *models.Store, h provenance.PromptHistory) provenance.PromptHistory {
	if len(h) == 0 {
		return nil
	}
	return h.Shown(Namer(ctx, db))
}

// FromCloudID is a cloud chat model as people read it: "cloud/glm-flash" reads "GLM Flash".
// Pickers list it under Cloud, so its name doesn't repeat that.
func FromCloudID(id string) string {
	return FromID(strings.TrimPrefix(id, "cloud/"))
}

// GatewayID is the ID the cloud gateway knows a cloud chat model by: a cloud/ alias as written,
// and a provider's model, which Studio names "cloud/<provider>/<model>", without Studio's prefix.
func GatewayID(id string) string {
	if rest := strings.TrimPrefix(id, "cloud/"); strings.Contains(rest, "/") {
		return rest
	}
	return id
}

// CloudID is Studio's ID for a chat model the gateway knows as id, undoing GatewayID.
func CloudID(id string) string {
	if IsCloud(id) {
		return id
	}
	return "cloud/" + id
}

// IsCloud reports whether a chat model ID names a cloud model ("cloud/…") rather than a
// Radiance one.
func IsCloud(id string) bool { return strings.HasPrefix(id, "cloud/") }
