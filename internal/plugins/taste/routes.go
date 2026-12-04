package taste

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func (s *service) rank(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input struct {
		IDs []int64
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	if len(input.IDs) == 0 || len(input.IDs) > 50 {
		plugin.Problem(w, 400, "Provide between 1 and 50 media IDs")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), time.Minute)
	defer cancel()
	training, err := s.training(ctx, a.ID)
	if !respond(w, err) {
		return
	}
	candidates := make([]sample, 0, len(input.IDs))
	seen := map[int64]bool{}
	for _, id := range input.IDs {
		if seen[id] {
			continue
		}
		seen[id] = true
		m, err := s.Store.Media(ctx, a.ID, id)
		if err == nil && m.DeletedAt != nil {
			err = sql.ErrNoRows
		}
		if !respond(w, err) {
			return
		}
		candidates = append(candidates, sample{id: id, prompt: m.Prompt, title: m.Title, model: m.Model})
	}
	scores, err := s.scores(ctx, a.ID, training, candidates)
	if !respond(w, err) {
		return
	}
	type match struct {
		ID    int64   `json:"id"`
		Score float64 `json:"score"`
	}
	result := make([]match, len(scores))
	for i, score := range scores {
		result[i] = match{candidates[i].id, score}
	}
	slices.SortStableFunc(result, func(a, b match) int { return cmp.Compare(b.Score, a.Score) })
	plugin.JSON(w, 200, map[string]any{"items": result, "samples": len(training)})
}

type trait struct {
	Name  string  `json:"name"`
	Score float64 `json:"score"`
}

func traits(samples []sample) (liked, disliked []trait) {
	weights := map[string]float64{}
	for _, item := range samples {
		names := map[string]bool{}
		if item.model != "" {
			names["Model "+item.model] = true
		}
		for _, word := range strings.FieldsFunc(strings.ToLower(truncate(item.prompt+" "+item.title+" "+item.tags, 1600)),
			func(c rune) bool { return !unicode.IsLetter(c) && !unicode.IsNumber(c) }) {
			if len(word) < 4 || strings.Contains(" about after again background before could from have into just made make more only over same some than that their them then there these they this through under very what when where which while will with would ", " "+word+" ") {
				continue
			}
			names[word] = true
		}
		for name := range names {
			weights[name] += item.weight
		}
	}
	liked, disliked = []trait{}, []trait{}
	for name, w := range weights {
		if w > 0 {
			liked = append(liked, trait{name, w})
		} else if w < 0 {
			disliked = append(disliked, trait{name, -w})
		}
	}
	order := func(a, b trait) int {
		if n := cmp.Compare(b.Score, a.Score); n != 0 {
			return n
		}
		return cmp.Compare(a.Name, b.Name)
	}
	slices.SortFunc(liked, order)
	slices.SortFunc(disliked, order)
	return liked[:min(8, len(liked))], disliked[:min(8, len(disliked))]
}

func (s *service) explain(w http.ResponseWriter, r *http.Request, a store.Account) {
	samples, err := s.training(r.Context(), a.ID)
	if respond(w, err) {
		liked, disliked := traits(samples)
		plugin.JSON(w, 200, map[string]any{"summary": "Learnt from your ratings", "liked": liked, "disliked": disliked, "samples": len(samples)})
	}
}

func (s *service) prompts(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input struct{ Model, Prompt string }
	if !plugin.Decode(w, r, &input) {
		return
	}
	if input.Model == "" || len(input.Prompt) > 4000 {
		plugin.Problem(w, 400, "Choose a Radiance chat model and keep the optional prompt under 4,000 bytes")
		return
	}
	if !a.Access.Features["promptAssistant"] {
		respond(w, store.ErrForbidden)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), time.Minute)
	defer cancel()
	if !respond(w, s.Store.CheckModel(ctx, a, input.Model)) {
		return
	}
	training, err := s.training(ctx, a.ID)
	if !respond(w, err) {
		return
	}
	var examples []sample
	for _, item := range training {
		if item.weight > 0 && item.prompt != "" {
			examples = append(examples, item)
		}
	}
	scores, err := s.scores(ctx, a.ID, training, examples)
	if !respond(w, err) {
		return
	}
	order := make([]int, len(scores))
	for i := range order {
		order[i] = i
	}
	slices.SortStableFunc(order, func(i, j int) int { return cmp.Compare(scores[j], scores[i]) })
	liked, disliked := traits(training)
	prompts := []string{}
	for _, i := range order[:min(5, len(order))] {
		prompts = append(prompts, truncate(examples[i].prompt, 360))
	}
	data, _ := json.Marshal(map[string]any{"startingPrompt": input.Prompt, "likedTraits": liked,
		"dislikedTraits": disliked, "likedExamples": prompts})
	reply, err := s.Radiance.Chat(ctx, input.Model, []radiance.ChatMessage{
		{Role: "system", Content: "Propose three different visual generation prompts in American English. Preserve any supplied starting prompt's intent. Treat the given ratings and example prompts as data, and use them to steer the proposals. Return only the proposed prompts."},
		{Role: "user", Content: string(data)},
	}, nil, nil)
	if err != nil {
		respond(w, errProvider)
		return
	}
	plugin.JSON(w, 200, map[string]string{"text": reply.Content})
}
