package seeing

import (
	"context"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// Criterion is one thing a picture is scored on, by its key in the reply.
type Criterion struct{ Key, Means string }

// Score scores an image, or a clip by its frames in order, out of 10 on each criterion, by its key. card is the
// model's own.
func (e Eye) Score(ctx context.Context, card radiance.Model, prompt string, clip bool, images []string, criteria []Criterion) (map[string]float64, error) {
	shown := "The image was made from this prompt: "
	if clip {
		shown = "These frames, in order, are from one video made from this prompt: "
	}
	instruction := shown + prompt + "\n\nScore it from 0 (unusable) to 10 (flawless) on each of:\n"
	example := []string{}
	for _, c := range criteria {
		instruction += "- " + c.Key + ": " + c.Means + "\n"
		example = append(example, `"`+c.Key+`":7.5`)
	}
	instruction += "\nBe strict and use the whole scale: 5 is ordinary, 9 is rare. Reply with JSON only: {" + strings.Join(example, ",") + "}"
	scores, _, err := asking.Write(asking.Because(asking.WithJob(ctx, "benchmark"), e.Model, statistics.ReasonVision),
		[]radiance.ChatMessage{{Role: "user", Content: instruction, Images: images}},
		func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
			reply, err := asking.Ask(asking.WithReasoningEffort(asking.Fit(ctx, card), "none"), e.Server, e.Model, messages, nil, nil)
			return reply.Content, err
		}, func(scores *map[string]float64) string {
			for _, c := range criteria {
				if score, ok := (*scores)[c.Key]; !ok || score < 0 || score > 10 {
					return "Give " + c.Key + " a number from 0 to 10."
				}
			}
			return ""
		})
	return scores, err
}
