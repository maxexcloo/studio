package chat

import "strings"

// avoidOffered tells a refreshed suggestion call which labels were already shown so it picks
// genuinely different directions instead of repeating itself.
func avoidOffered(offered []string) string {
	labels := []string{}
	for _, label := range offered[:min(20, len(offered))] {
		if label = menuText(label, 40); label != "" {
			labels = append(labels, label)
		}
	}
	if len(labels) == 0 {
		return ""
	}
	return "\nAlready offered, so suggest genuinely different directions instead: " + strings.Join(labels, "; ") + "."
}
