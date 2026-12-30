package radiance

import (
	"slices"
	"strings"
	"unicode"
)

// BaseSuits reports whether a LoRA made for base runs on a model that takes taken: the same base
// model or a variant of it, across Civitai and Radiance naming differences (Flux.2 D vs Flux 2,
// ZImageTurbo vs Z-Image, Wan Video 2.1 T2V vs Wan 2.1, LTXV 2 vs LTX-2, Qwen vs Qwen-Image,
// Qwen-Image 2.1 vs Qwen 2.1, MiniMax H3 vs FastH3), without conflating distinct versions or
// architectures (Qwen 2.1 vs Qwen 2, Illustrious vs SDXL, Flux.1 S vs Flux.1 D) or what makes
// images with what makes videos (MiniMax H3 Turbo Image vs MiniMax H3, Flux 3 Video vs Flux 3).
// The browser's suits (frontend/src/features/models/lora-base.ts) keeps the same rules.
func BaseSuits(base, taken string) bool {
	have, want := baseTokens(base), baseTokens(taken)
	if len(have) == 0 || len(want) == 0 {
		return false
	}
	makes, takes := BaseKind(base), BaseKind(taken)
	if takes == "" && (want[0] == "wan" || want[0] == "ltx") {
		// Wan 2.1 and LTX-2 make videos without saying so.
		takes = "video"
	}
	if makes != "" && takes != "" && makes != takes || makes == "video" && takes == "" {
		return false
	}
	// H3's two models are told apart by kind alone, wherever and however a name says it.
	if have[0] == "h3" && want[0] == "h3" {
		have, want = slices.DeleteFunc(have, saysKind), slices.DeleteFunc(want, saysKind)
	}
	target := strings.Join(want, "")
	for i := 1; i <= len(have); i++ {
		if i < len(have) && isVersionToken(have[i]) {
			continue
		}
		if strings.Join(have[:i], "") == target {
			return true
		}
	}
	return false
}

// BaseKind is what a base model's name says it makes, "image" or "video", by the last word that
// says (Image to Video makes videos); empty where it doesn't say. H3 makes videos unless its name
// says images.
func BaseKind(base string) string {
	words := baseWords(base)
	for _, word := range slices.Backward(words) {
		if kind := kindWords[word]; kind != "" {
			return kind
		}
	}
	if tokens := normaliseBaseTokens(words); len(tokens) > 0 && tokens[0] == "h3" {
		return "video"
	}
	return ""
}

// kindWords are the words of a base model's name that say what it makes.
var kindWords = map[string]string{
	"image": "image", "t2i": "image", "i2i": "image",
	"video": "video", "t2v": "video", "i2v": "video", "fl2v": "video", "ref2v": "video", "ti2v": "video", "ltxv": "video",
}

func saysKind(token string) bool { return kindWords[token] != "" }

// MayTakeBase reports whether a model with these capabilities could run a LoRA made for base, as
// far as what each makes says: one for images never runs on a model that makes only videos, nor
// one for videos on a model that makes only images.
func (c Capabilities) MayTakeBase(base string) bool {
	if c.Image == c.Video {
		return true
	}
	kind := BaseKind(base)
	return kind == "" || (kind == "image") == c.Image
}

// isVersionToken reports whether s is a numeric version token such as "1", "2" or "2.1",
// so a bare family name like "Flux" does not falsely match versioned bases like "Flux.1 D" or "Flux.2 D".
func isVersionToken(s string) bool {
	if s == "" {
		return false
	}
	dot := false
	for i, r := range s {
		if r == '.' {
			if dot || i == 0 || i == len(s)-1 {
				return false
			}
			dot = true
			continue
		}
		if !unicode.IsDigit(r) {
			return false
		}
	}
	return true
}

// baseTokens splits a base model name into canonical lowercase tokens.
func baseTokens(name string) []string { return normaliseBaseTokens(baseWords(name)) }

// baseWords splits a base model name into its own lowercase words, keeping decimal version
// numbers together (2.1, 3.5) while splitting dots between letters and digits (Flux.2 -> flux 2)
// and camelCase boundaries (ZImageTurbo -> z image turbo).
func baseWords(name string) []string {
	var b strings.Builder
	rs := []rune(name)
	for i, r := range rs {
		switch {
		case unicode.IsSpace(r) || r == '_' || r == '-':
			b.WriteByte(' ')
		case r == '.':
			if i > 0 && i+1 < len(rs) && unicode.IsDigit(rs[i-1]) && unicode.IsDigit(rs[i+1]) {
				b.WriteRune(r)
			} else {
				b.WriteByte(' ')
			}
		default:
			if i > 0 {
				prev := rs[i-1]
				nextLower := i+1 < len(rs) && unicode.IsLower(rs[i+1])
				switch {
				case unicode.IsLower(prev) && unicode.IsUpper(r):
					b.WriteByte(' ')
				case unicode.IsUpper(prev) && unicode.IsUpper(r) && nextLower:
					b.WriteByte(' ')
				case unicode.IsLetter(prev) && unicode.IsDigit(r) && !isSizeToken(rs, i) && letterRunBefore(rs, i) >= 2:
					b.WriteByte(' ')
				}
			}
			b.WriteRune(unicode.ToLower(r))
		}
	}
	return strings.Fields(b.String())
}

// letterRunBefore counts consecutive letters in the current camelCase word immediately before index i.
func letterRunBefore(rs []rune, i int) int {
	n := 0
	for j := i - 1; j >= 0 && unicode.IsLetter(rs[j]); j-- {
		n++
		if unicode.IsUpper(rs[j]) && j > 0 && unicode.IsLower(rs[j-1]) {
			break
		}
	}
	return n
}

// isSizeToken keeps parameter/channel labels like A14B or I2V intact instead of splitting before digits.
func isSizeToken(rs []rune, digitAt int) bool {
	if digitAt+1 < len(rs) && unicode.IsLetter(rs[digitAt+1]) {
		return true
	}
	if digitAt+2 < len(rs) && unicode.IsDigit(rs[digitAt+1]) && unicode.IsLetter(rs[digitAt+2]) {
		return true
	}
	return false
}

func normaliseBaseTokens(tokens []string) []string {
	if len(tokens) == 0 {
		return nil
	}
	// Stable Diffusion long forms.
	if len(tokens) >= 2 && tokens[0] == "stable" && tokens[1] == "diffusion" {
		if len(tokens) >= 3 && tokens[2] == "xl" {
			tokens = append([]string{"sdxl"}, tokens[3:]...)
		} else {
			tokens = append([]string{"sd"}, tokens[2:]...)
		}
	}
	switch {
	case len(tokens) == 1 && tokens[0] == "qwen":
		return []string{"qwen", "image"}
	case len(tokens) >= 3 && tokens[0] == "qwen" && tokens[1] == "image" && isVersionToken(tokens[2]):
		tokens = append([]string{"qwen"}, tokens[2:]...)
	case tokens[0] == "sdxl" && len(tokens) >= 2 && tokens[1] == "1.0":
		tokens = append([]string{"sdxl"}, tokens[2:]...)
	case tokens[0] == "wan" && len(tokens) >= 2 && tokens[1] == "video":
		tokens = append([]string{"wan"}, tokens[2:]...)
	case tokens[0] == "ltxv":
		if len(tokens) >= 2 && len(tokens[1]) > 0 && unicode.IsDigit(rune(tokens[1][0])) {
			tokens = append([]string{"ltx"}, tokens[1:]...)
		} else {
			tokens = append([]string{"ltx", "video"}, tokens[1:]...)
		}
	case tokens[0] == "mini" && len(tokens) >= 3 && tokens[1] == "max" && tokens[2] == "h3":
		tokens = tokens[2:]
	case tokens[0] == "minimax" && len(tokens) >= 2 && tokens[1] == "h3":
		tokens = tokens[1:]
	case tokens[0] == "fast" && len(tokens) >= 2 && tokens[1] == "h3":
		tokens = tokens[1:]
	case tokens[0] == "fasth3":
		tokens = append([]string{"h3"}, tokens[1:]...)
	case tokens[0] == "hi" && len(tokens) >= 3 && tokens[1] == "dream" && tokens[2] == "i1":
		tokens = append([]string{"hi", "dream"}, tokens[3:]...)
	case tokens[0] == "hidream" && len(tokens) >= 2 && tokens[1] == "i1":
		tokens = append([]string{"hidream"}, tokens[2:]...)
	case tokens[0] == "flux" && len(tokens) >= 3 && (tokens[1] == "1" || tokens[1] == "2"):
		tokens = slices.Clone(tokens)
		switch tokens[2] {
		case "d":
			tokens[2] = "dev"
		case "s":
			tokens[2] = "schnell"
		}
	}
	return tokens
}
