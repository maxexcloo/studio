package writer

import "strings"

// Learnt says what was learnt of a person beside their themes and words, for the writers Taste steers: what
// they often ask for, the words they lean away from, and the models and LoRAs they like, best first.
func Learnt(asks, away, models, loras []string) string {
	var parts []string
	for _, part := range []struct {
		label string
		list  []string
	}{{"Often asks for ", asks}, {"Leans away from ", away},
		{"Liked models: ", models[:min(3, len(models))]}, {"Liked LoRAs: ", loras[:min(3, len(loras))]}} {
		if len(part.list) > 0 {
			parts = append(parts, part.label+strings.Join(part.list, ", ")+".")
		}
	}
	return strings.Join(parts, " ")
}
