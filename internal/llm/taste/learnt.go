package taste

import "strings"

// Learnt says what was learnt of a person beside their themes, words and requests, for the writers Taste
// steers: the models and LoRAs they like, best first, and those they plainly don't (Poor), the worst first.
func Learnt(liked, disliked map[string][]string) string {
	var parts []string
	for _, side := range []struct {
		lead string
		of   map[string][]string
	}{{"Liked", liked}, {"Disliked", disliked}} {
		for _, part := range []struct{ kind, name string }{{"models", "models"}, {"loras", "LoRAs"}} {
			if list := side.of[part.kind]; len(list) > 0 {
				parts = append(parts, side.lead+" "+part.name+": "+strings.Join(list[:min(3, len(list))], ", ")+".")
			}
		}
	}
	return strings.Join(parts, " ")
}

// A model or LoRA is liked poorly once PoorAfter of its results are judged and less than poorRate of them liked.
const (
	PoorAfter = 8
	poorRate  = .3
)

// Poor reports whether the judged results of a model or LoRA show plainly that the person doesn't like it, rather
// than that one was discarded or that it is much used.
func Poor(liked, judged int) bool {
	return judged >= PoorAfter && float64(liked)/float64(judged) < poorRate
}
