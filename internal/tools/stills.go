package tools

import (
	"context"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// Still is one picture to make of characters, all of a batch in one shape.
type Still struct {
	Prompt     string
	Characters []store.Character
	// History is the steps that led to the prompt, empty where they aren't known.
	History store.PromptHistory
}

// Stills are the jobs that make each still in the aspect, unqueued: on the model, or without one on
// the account's default, an edit model where a still's characters have pictures to follow. For Chat
// and MCP they keep to Taste's Always and Never rules, as generate does.
func Stills(ctx context.Context, deps plugin.Services, a store.Account, model, aspect string, stills []Still) ([]store.Job, error) {
	s := services{deps}
	assistant := !Typed(ctx)
	entries, err := s.catalogue(ctx, a, "image")
	if err != nil {
		return nil, err
	}
	type pick struct {
		model    string
		switched bool
	}
	picked := map[bool]pick{}
	jobs := make([]store.Job, 0, len(stills))
	for _, still := range stills {
		prompt := still.Prompt
		names := make([]string, len(still.Characters))
		for i, character := range slices.Backward(still.Characters) {
			prompt = character.Prompt(prompt)
			names[i] = character.Name
		}
		if assistant {
			if err := s.wanted(ctx, a, true, prompt); err != nil {
				return nil, err
			}
		}
		pictures := store.CharacterReferences(still.Characters)
		edits := len(pictures) > 0
		use, ok := picked[edits]
		if !ok {
			use.model = modelID(entries, model)
			if model == "" {
				kind := "image"
				if edits {
					kind = "edit"
				}
				use.model, use.switched, err = s.pickModel(ctx, a, kind, "")
				// Without a model that takes their pictures, characters keep to their appearance in words.
				if err != nil && edits {
					use.model, use.switched, err = s.pickModel(ctx, a, "image", "")
				}
			} else if s.Queue.ProviderOf("image", use.model) != store.ProviderCloud {
				err = s.served(ctx, a, entries, "image", []string{use.model})
			}
			if err != nil {
				return nil, err
			}
			picked[edits] = use
		}
		var card queue.Capabilities
		if i := slices.IndexFunc(entries, func(e modelEntry) bool { return e.ID == use.model }); i >= 0 {
			card = entries[i].Capabilities
		} else if s.Cloud != nil && s.Cloud.Generation != nil {
			card, _ = s.Cloud.Generation(use.model)
		}
		size, err := sizeFor(generateArgs{Kind: "image", Aspect: aspect}, card)
		if err != nil {
			return nil, err
		}
		count := int64(1)
		in := store.JobInput{Settings: store.Settings{Size: size, Count: &count, References: withPictures("image", nil, pictures, card)}, Prompt: prompt, Enhance: "off"}
		if assistant {
			if err := s.wantedSettings(ctx, a, use.model, in.Settings, card); err != nil {
				return nil, err
			}
		}
		provider := s.Queue.ProviderOf("image", use.model)
		if provider == store.ProviderCloud {
			in.Count = nil
		}
		job := in.Job("image", provider)
		job.Model, job.History = use.model, still.History
		if !job.History.Began() {
			job.History = s.Queue.Beginning(ctx, still.Prompt, "")
		}
		if len(names) > 0 {
			job.History = job.History.With(store.PromptStep{Step: store.StepCharacters, Detail: strings.Join(names, ", "), Prompt: prompt})
		}
		if use.switched {
			job = s.Queue.Switched(job, "", "")
		}
		jobs = append(jobs, job)
	}
	return jobs, nil
}
