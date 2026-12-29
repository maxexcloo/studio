package tools

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// Shot is one picture to make of characters, or with a Still one clip that starts from it.
type Shot struct {
	Prompt     string
	Characters []store.Character
	// History is the steps that led to the prompt, empty where they aren't known.
	History store.PromptHistory
	Still   int64
	Seconds int
}

// Shots are the jobs that make each shot in the aspect, unqueued: all stills or all clips, on the
// model, or without one on the account's default, an edit model where a still's characters have
// pictures to follow. For Chat and MCP they keep to Taste's Always and Never rules, as generate does.
func Shots(ctx context.Context, deps plugin.Services, a store.Account, model, aspect string, shots []Shot) ([]store.Job, error) {
	s := services{deps}
	kind := "image"
	if len(shots) > 0 && shots[0].Still != 0 {
		kind = "video"
	}
	entries, err := s.catalogue(ctx, a, kind)
	if err != nil {
		return nil, err
	}
	assistant := !Typed(ctx)
	type pick struct {
		model    string
		switched bool
		card     queue.Capabilities
	}
	picked := map[string]pick{}
	jobs := make([]store.Job, 0, len(shots))
	for _, shot := range shots {
		prompt := shot.Prompt
		names := make([]string, len(shot.Characters))
		for i, character := range slices.Backward(shot.Characters) {
			prompt = character.Prompt(prompt)
			names[i] = character.Name
		}
		if assistant {
			if err := s.wanted(ctx, a, true, prompt); err != nil {
				return nil, err
			}
		}
		pictures := store.CharacterReferences(shot.Characters)
		use := kind
		if kind == "image" && len(pictures) > 0 {
			use = "edit"
		}
		on, ok := picked[use]
		if !ok {
			if on.model, on.switched, err = s.shotModel(ctx, a, entries, use, model); err != nil {
				return nil, err
			}
			on.card = s.cardOf(entries, on.model)
			picked[use] = on
		}
		size, err := sizeFor(generateArgs{Kind: kind, Aspect: aspect}, on.card)
		if err != nil {
			return nil, err
		}
		settings := store.Settings{Size: size}
		provider := s.Queue.ProviderOf(kind, on.model)
		if kind == "video" {
			if on.card.Kind != "" && !on.card.StartFrame {
				return nil, invalid(on.model + " can't start from a picture; choose another video model")
			}
			if l := on.card.Length; l != nil && float64(shot.Seconds)*l.FPS > float64(max(l.MaxFrames, l.MaxLongFrames)) {
				return nil, invalid(fmt.Sprintf("%s makes clips up to %d seconds; shorten the longer shots or choose another video model",
					on.model, int(float64(max(l.MaxFrames, l.MaxLongFrames))/l.FPS)))
			}
			seconds := float64(shot.Seconds)
			settings.Seconds, settings.References = &seconds, []store.Reference{{ID: shot.Still, Role: "start"}}
		} else if provider != store.ProviderCloud {
			// Radiance makes its own default count unless told.
			one := int64(1)
			settings.Count = &one
		}
		settings.References = withPictures(kind, settings.References, pictures, on.card)
		if assistant {
			if err := s.wantedSettings(ctx, a, on.model, settings, on.card); err != nil {
				return nil, err
			}
		}
		job := store.JobInput{Settings: settings, Prompt: prompt, Enhance: "off"}.Job(kind, provider)
		job.Model, job.History, job.Characters = on.model, shot.History, store.CharacterIDs(shot.Characters)
		if !job.History.Began() {
			job.History = s.Queue.Beginning(ctx, shot.Prompt, "")
		}
		if len(names) > 0 {
			job.History = job.History.With(store.PromptStep{Step: store.StepCharacters, Detail: strings.Join(names, ", "), Prompt: prompt})
		}
		if kind == "video" {
			job.ParentID, job.Action = &shot.Still, "animate"
		}
		if on.switched {
			job = s.Queue.Switched(job, "", "")
		}
		jobs = append(jobs, job)
	}
	return jobs, nil
}

// ClipLength is the lengths made by the model Shots makes clips on: the one named, or without one the
// account's default. It is nil while that isn't known, as when Radiance doesn't answer.
func ClipLength(ctx context.Context, deps plugin.Services, a store.Account, model string) *queue.VideoLength {
	s := services{deps}
	entries, err := s.catalogue(ctx, a, "video")
	if err != nil {
		return nil
	}
	on, _, err := s.shotModel(ctx, a, entries, "video", model)
	if err != nil {
		return nil
	}
	return s.cardOf(entries, on).Length
}

// shotModel is the model named, or its class (fast or quality), once Radiance serves it, else the account's for the kind (image,
// edit or video), and whether that switched from a default no longer served.
func (s services) shotModel(ctx context.Context, a store.Account, entries []modelEntry, kind, named string) (string, bool, error) {
	if named != "" && !store.IsSpeed(named) {
		output := kind
		if kind == "edit" {
			output = "image"
		}
		id := modelID(entries, named)
		if s.Queue.ProviderOf(output, id) == store.ProviderCloud {
			return id, false, nil
		}
		return id, false, s.served(ctx, a, entries, output, []string{id})
	}
	model, switched, err := s.resolveTier(ctx, a, kind, named)
	switch {
	case err != nil && kind == "edit":
		// Without a model that takes their pictures, characters keep to their appearance in words.
		return s.resolveTier(ctx, a, "image", named)
	case err == nil && kind == "video":
		// A default that only makes video from words gives way to one that starts from the still.
		if card := s.cardOf(entries, model); card.Kind != "" && !card.StartFrame {
			if i := slices.IndexFunc(entries, func(e modelEntry) bool { return e.Capabilities.StartFrame }); i >= 0 {
				return entries[i].ID, true, nil
			}
		}
	}
	return model, switched, err
}

// cardOf is what a model of the entries, or of the cloud's, can do.
func (s services) cardOf(entries []modelEntry, model string) queue.Capabilities {
	if i := slices.IndexFunc(entries, func(e modelEntry) bool { return e.ID == model }); i >= 0 {
		return entries[i].Capabilities
	}
	if s.Cloud != nil && s.Cloud.Generation != nil {
		card, _ := s.Cloud.Generation(model)
		return card
	}
	return queue.Capabilities{}
}
