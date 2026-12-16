package chat

import (
	"math/rand/v2"
	"strings"
)

// Each suggestion call leans toward two entries of its menu's pool, picked at random, so the same
// item gets different ideas each time.
var (
	leanIdeas = []string{
		"a different scale (tiny or vast)", "a different era", "another culture's version of it",
		"the same subject in an unlikely place", "the moment just before", "the aftermath",
		"an object's point of view", "a quieter, more intimate take", "a crowded, busy take",
		"a hand-made medium", "night instead of day", "a single striking color",
	}
	leanEdits = []string{
		"the hands", "the background", "the clothing", "a prop", "the expression", "the light",
		"the weather", "a small story detail", "the color palette", "texture and material",
	}
	leanRecreate = []string{
		"a viewpoint from above", "a viewpoint from ground level", "through a foreground object",
		"a reflection", "the moment after", "a second person or animal", "a different season",
		"a different medium", "a much wider world", "an intimate close detail",
	}
	leanMotion = []string{
		"sound that drives the action", "a reaction shot", "a reveal", "a prop doing something",
		"weather or light changing", "a camera move that isolates a detail", "a line of dialogue",
		"something entering the frame",
	}
	// leanChanges serves menus that mix small edits with new versions.
	leanChanges = append(append([]string{}, leanEdits...), leanRecreate...)
)

// vary is the end of a suggestion instruction that leans toward two of pool's entries and away from
// the labels already offered.
func vary(pool, offered []string) string {
	picks := rand.Perm(len(pool))
	text := "\nThis time lean toward: " + pool[picks[0]] + "; " + pool[picks[1]] + "."
	labels := []string{}
	for _, label := range offered[:min(20, len(offered))] {
		if label = menuText(label, 40); label != "" {
			labels = append(labels, label)
		}
	}
	if len(labels) > 0 {
		text += "\nAlready offered, so offer something else: " + strings.Join(labels, "; ") + "."
	}
	return text
}
