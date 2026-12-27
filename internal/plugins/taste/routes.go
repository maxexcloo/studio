package taste

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

// learnt is what Studio learnt from an account's ratings and creations, less what its preferences
// already say.
type learnt struct {
	Liked    []trait `json:"liked"`
	Disliked []trait `json:"disliked"`
	Samples  int     `json:"samples"`
	// Creations counts the unrated results the person made that teach too.
	Creations int `json:"creations"`
}

// explanation is cached per account until Taste's observed events say its inputs changed.
func (s *service) explanation(ctx context.Context, account int64) (learnt, error) {
	s.mu.Lock()
	out, ok := s.learnt[account]
	changes := s.changes
	s.mu.Unlock()
	if ok {
		return out, nil
	}
	samples, p, err := s.samples(ctx, account)
	if err != nil {
		return learnt{}, err
	}
	liked, disliked := traits(samples, p)
	open := func(t trait) bool { return owned(p, t) }
	// A result can be both starred and rated in Dream; it counts once.
	rated, made := map[int64]bool{}, 0
	for _, item := range samples {
		if item.made {
			made++
		} else {
			rated[item.id] = true
		}
	}
	out = learnt{slices.DeleteFunc(liked, open), slices.DeleteFunc(disliked, open), len(rated), made}
	for _, side := range [][]trait{out.Liked, out.Disliked} {
		for i, t := range side {
			if t.Kind == "models" {
				side[i].ModelName = radiance.NameOfModel(ctx, s.Store, t.Name)
			}
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	// A change while this ran may have made it stale.
	if s.changes == changes {
		s.learnt[account] = out
	}
	return out, nil
}

// stale drops account's cached explanation.
func (s *service) stale(account int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.learnt, account)
	s.changes++
}

type promptIdea struct {
	Label  string `json:"label"`
	Brief  string `json:"brief,omitempty"`
	Prompt string `json:"prompt"`
}

var promptIdeasInstruction = prompts.Lines("Propose four distinct, ready-to-run visual generation prompts. Steer toward what the person enjoys while strictly honoring every exclusion. Never copy or paraphrase an example prompt; vary the setting, subject or action, light and framing across the four ideas to fit each concept naturally. If a starting prompt is provided, keep its subject and intent and take it four different ways.",
	prompts.Data("the person's ratings, example prompts and taste profile"), prompts.Craft, prompts.Menu, prompts.AmericanEnglish, prompts.Adults,
	prompts.JSON(`{"ideas": [{"label": "<title>", "brief": "<short brief>", "prompt": "<prompt text>"}]}`))

// ideasInstruction is the Prompt Ideas instruction for a draft that makes kind with references
// reference images, moving away from the labels already offered.
func ideasInstruction(kind string, references int, offered []string) string {
	instruction := prompts.Lines(promptIdeasInstruction, prompts.Output(kind))
	if references > 0 {
		instruction += fmt.Sprintf("\nThe generation also uses %d reference image(s), attached when you can see images; build every idea around them, and a prompt may refer to them as reference image 1 and so on.", references)
	}
	labels := make([]string, 0, min(20, len(offered)))
	for _, label := range offered[:min(20, len(offered))] {
		if label = radiance.Line(label, 40); label != "" {
			labels = append(labels, label)
		}
	}
	if len(labels) > 0 {
		instruction += "\nAlready offered, so suggest genuinely different ideas instead: " + strings.Join(labels, "; ") + "."
	}
	return instruction
}

// draftKind is what the draft's generation model makes, image or video, or "" when it names
// neither; reads says whether writer, when a local chat model, reads images.
func (s *service) draftKind(ctx context.Context, a store.Account, generation, writer string) (kind string, reads bool, err error) {
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return "", false, err
	}
	c, _, err := library.Generation(ctx, s.Store, s.Cloud, models, generation)
	for _, m := range models {
		if m.ID == writer {
			reads = m.Capabilities.ImageInput
		}
	}
	return c.Kind, reads, err
}

type promptsForm struct {
	Model  string `json:"model"`
	Prompt string `json:"prompt,omitempty"`
	// GenerationModel and ReferenceIDs are the draft's, which the ideas are written for.
	GenerationModel string   `json:"generationModel,omitempty"`
	ReferenceIDs    []int64  `json:"referenceIds,omitempty"`
	Offered         []string `json:"offered,omitempty"`
}

type promptIdeas struct {
	Ideas []promptIdea `json:"ideas"`
}

func (s *service) prompts(ctx context.Context, a store.Account, in promptsForm) (promptIdeas, error) {
	if in.Model == "" || len(in.Prompt) > 4000 {
		return promptIdeas{}, plugin.ToolError{Message: "Choose an available text model and keep the optional prompt under 4,000 bytes"}
	}
	if !a.Access.Features["promptAssistant"] {
		return promptIdeas{}, store.FeatureError("promptAssistant")
	}
	ctx = radiance.WithJob(ctx, "taste-ideas")
	ctx = radiance.WithUncensored(ctx, a.Access.Features["uncensoredModels"])
	cloud := radiance.CloudModel(in.Model)
	reads := false
	if cloud {
		if s.Cloud == nil || s.Cloud.Chat == nil || !a.Access.Features["cloudModels"] ||
			strings.HasSuffix(in.Model, "-uncensored") && !a.Access.Features["uncensoredModels"] {
			return promptIdeas{}, plugin.ToolError{Message: "Choose an available text model"}
		}
		if !a.Access.Features["uncensoredModels"] {
			restricted, err := s.Store.RestrictedModels(ctx)
			if err != nil {
				return promptIdeas{}, err
			}
			if restricted[in.Model] {
				return promptIdeas{}, plugin.ToolError{Message: "Choose an available text model"}
			}
		}
		if s.Cloud.Models != nil {
			listed, err := s.Cloud.Models(ctx)
			if err != nil {
				return promptIdeas{}, errProvider
			}
			i := slices.IndexFunc(listed, func(m radiance.Model) bool { return m.ID == in.Model && m.Capabilities.Chat })
			if i < 0 {
				return promptIdeas{}, plugin.ToolError{Message: "Choose an available text model"}
			}
			reads = listed[i].Capabilities.ImageInput
		}
	} else if err := s.Store.CheckModel(ctx, a, in.Model); err != nil {
		return promptIdeas{}, err
	}
	references := in.ReferenceIDs[:min(queue.MaxReferences, len(in.ReferenceIDs))]
	kind := ""
	if in.GenerationModel != "" || len(references) > 0 && !cloud {
		var local bool
		var err error
		if kind, local, err = s.draftKind(ctx, a, in.GenerationModel, in.Model); err != nil {
			return promptIdeas{}, err
		}
		reads = reads || local
	}
	steering, err := s.steering(ctx, a.ID, "suggestions")
	if err != nil {
		return promptIdeas{}, err
	}
	var raw []sample
	p := defaultPreferences()
	if steering.On {
		if raw, p, err = s.samples(ctx, a.ID); err != nil {
			return promptIdeas{}, err
		}
	}
	facts, err := ReadFacts(ctx, s.Services)
	if err != nil {
		return promptIdeas{}, err
	}
	training := slices.Clone(raw)
	steer(training, p, facts)
	liked, disliked := traits(training, p)
	open := func(t trait) bool { return owned(p, t) }
	liked = slices.DeleteFunc(liked, open)
	disliked = slices.DeleteFunc(disliked, open)
	var examples []sample
	for _, item := range training {
		if item.weight > 0 && item.prompt != "" {
			examples = append(examples, item)
		}
	}
	scores, err := s.scores(ctx, a.ID, training, examples)
	if err != nil {
		return promptIdeas{}, err
	}
	order := make([]int, len(scores))
	for i := range order {
		order[i] = i
	}
	slices.SortStableFunc(order, func(i, j int) int { return cmp.Compare(scores[j], scores[i]) })
	likedPrompts := []string{}
	for _, i := range order[:min(5, len(order))] {
		likedPrompts = append(likedPrompts, radiance.Truncate(examples[i].prompt, 360))
	}
	// An idea naming what they never include is dropped, unless their own prompt names it.
	never := slices.DeleteFunc(steering.Phrases(), func(e string) bool { return taste.Mentions(in.Prompt, e) })
	avoidCues := slices.Clone(never)
	if steering.On {
		avoidCues = append(avoidCues, steering.Dislikes.IDs("words")...)
		avoidCues = append(avoidCues, steering.Dislikes.IDs("tags")...)
	}
	lineage, err := s.Store.LineageText(ctx, a.ID, references)
	if err != nil {
		return promptIdeas{}, err
	}
	if safety.Refused(slices.Concat([]string{in.Prompt}, steering.Liked(), lineage)...) {
		return promptIdeas{}, safety.ErrRefused
	}
	data, _ := json.Marshal(map[string]any{"startingPrompt": in.Prompt, "likedTraits": liked,
		"dislikedTraits": disliked, "likedExamples": likedPrompts, "taste": steering.Lines()})
	messages := []radiance.ChatMessage{
		{Role: "system", Content: ideasInstruction(kind, len(references), in.Offered) +
			"\nChoices drawn for the four ideas, one line each, in order; use each where the starting prompt and their taste leave it open:\n" +
			strings.Join(prompts.Cues(rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64())), 4,
				filterAxis(prompts.Settings, avoidCues), filterAxis(prompts.Actions, avoidCues),
				filterAxis(prompts.Lighting, avoidCues), filterAxis(prompts.Compositions, avoidCues)), "\n")},
		{Role: "user", Content: string(data)},
	}
	if reads {
		if messages[1].Images, err = s.ImageURLs(ctx, a.ID, references); err != nil {
			return promptIdeas{}, err
		}
	}
	ask := func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		if cloud {
			reply, err := s.Cloud.Chat(ctx, in.Model, messages)
			if !s.UncensoredOut(ctx, a, in.Model, err) {
				return reply, err
			}
			models, _ := s.Radiance.Catalogue(ctx, s.Store, a)
			return s.assistantReply(ctx, models, messages)
		}
		// A local model answers without reasoning first and in a JSON object where its card offers
		// them; one the catalogue can't list now answers as it is.
		models, _ := s.Radiance.Catalogue(ctx, s.Store, a)
		reply, err := s.Radiance.Chat(radiance.FitTo(ctx, models, in.Model), in.Model, messages, nil, nil)
		return reply.Content, err
	}
	var kept []promptIdea
	_, err = radiance.Write(ctx, messages, ask, func(parsed *struct{ Ideas []promptIdea }) string {
		kept = []promptIdea{}
		seen := map[string]bool{}
		var reason string
		for _, idea := range parsed.Ideas {
			idea = promptIdea{
				Label:  radiance.Line(idea.Label, 40),
				Brief:  radiance.Line(idea.Brief, 60),
				Prompt: strings.TrimSpace(idea.Prompt),
			}
			key := prompts.MenuKey(idea.Label)
			if key == "" || idea.Prompt == "" || len(idea.Prompt) > 16384 || seen[key] || safety.Refused(idea.Label, idea.Brief, idea.Prompt) {
				continue
			}
			if i := slices.IndexFunc(never, func(e string) bool {
				return taste.Mentions(idea.Label+" "+idea.Brief+" "+idea.Prompt, e)
			}); i >= 0 {
				if reason == "" {
					reason = `Your ideas included "` + never[i] + `", which the person never wants; rewrite without it.`
				}
				continue
			}
			if found := prompts.RefersBack(idea.Prompt); found != "" {
				if reason == "" {
					reason = `Your prompt referred to another prompt (` + found + `); write each idea to stand on its own.`
				}
				continue
			}
			seen[key] = true
			kept = append(kept, idea)
			if len(kept) == 4 {
				break
			}
		}
		if len(kept) == 0 {
			return cmp.Or(reason, "Your reply held no usable ideas.")
		}
		return ""
	})
	if err != nil {
		return promptIdeas{}, errProvider
	}
	return promptIdeas{kept}, nil
}

// filterAxis removes values matching any avoided phrase, falling back to axis if none remain.
func filterAxis(axis prompts.Axis, avoid []string) prompts.Axis {
	if len(avoid) == 0 {
		return axis
	}
	kept := slices.DeleteFunc(slices.Clone(axis.Values), func(v string) bool {
		return slices.ContainsFunc(avoid, func(e string) bool { return taste.Mentions(v, e) })
	})
	if len(kept) == 0 {
		return axis
	}
	return prompts.Axis{Name: axis.Name, Values: kept}
}
