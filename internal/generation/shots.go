package generation

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/prompthistory"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// Shot is one picture to make of characters, or with a Still one clip that starts from it.
type Shot struct {
	Prompt     string
	Characters []characters.Character
	// History is the steps that led to the prompt, empty where they aren't known.
	History provenance.PromptHistory
	Still   int64
	Seconds int
}

// clipWriters bounds how many clips' prompts are put in their model's format at once.
const clipWriters = 4

// Shots are the jobs that make each shot in the aspect, unqueued: all stills or all clips, on the
// model, or without one on the account's default, an edit model where a still's characters have
// pictures to follow. A clip's prompt is put in the format its model takes (domains.Writer.Clip). For Chat and MCP they keep to Taste's Always and Never rules, as generate does.
func (s Service) Shots(ctx context.Context, a accounts.Account, model, aspect string, shots []Shot) ([]jobs.Job, error) {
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
		card     capability.Set
	}
	picked := map[string]pick{}
	type take struct {
		on       pick
		settings provenance.Settings
		history  provenance.PromptHistory
		prompt   string
	}
	takes := make([]take, len(shots))
	for i, shot := range shots {
		prompt := shot.Prompt
		names := make([]string, len(shot.Characters))
		for n, character := range slices.Backward(shot.Characters) {
			prompt = character.Prompt(prompt)
			names[n] = character.Name
		}
		if assistant {
			if err := s.wanted(ctx, a, true, prompt); err != nil {
				return nil, err
			}
		}
		pictures := characters.CharacterReferences(shot.Characters)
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
		size, err := sizeFor(Request{Kind: kind, Aspect: aspect}, on.card)
		if err != nil {
			return nil, err
		}
		settings := provenance.Settings{Size: size}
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
			settings.Seconds, settings.References = &seconds, []provenance.Reference{{ID: shot.Still, Role: "start"}}
		} else if provider != provenance.ProviderCloud {
			// Radiance makes its own default count unless told.
			one := int64(1)
			settings.Count = &one
		}
		settings.References = withPictures(kind, settings.References, pictures, on.card)
		if assistant {
			if err := s.WantedSettings(ctx, a, on.model, settings, on.card); err != nil {
				return nil, err
			}
		}
		history := shot.History
		if !history.Began() {
			history = prompthistory.Beginning(ctx, shot.Prompt, "")
		}
		if len(names) > 0 {
			history = history.With(provenance.PromptStep{Step: provenance.StepCharacters, Detail: strings.Join(names, ", "), Prompt: prompt})
			history = besidePictures(history, kind, settings.References, pictures)
		}
		takes[i] = take{on, settings, history, prompt}
	}
	if kind == "video" {
		errs := make([]error, len(takes))
		slots := make(chan struct{}, clipWriters)
		var wg sync.WaitGroup
		for i := range takes {
			wg.Go(func() {
				slots <- struct{}{}
				defer func() { <-slots }()
				t := &takes[i]
				prompt, writer, err := s.Writer().Clip(ctx, a, domains.ClipBrief{Prompt: t.prompt, Model: t.on.model, Still: shots[i].Still, Seconds: shots[i].Seconds})
				if errs[i] = err; err == nil && prompt != t.prompt {
					t.prompt, t.history = prompt, t.history.With(provenance.PromptStep{Step: provenance.StepAdapted, Model: writer, Prompt: prompt})
				}
			})
		}
		wg.Wait()
		if err := cmp.Or(errs...); err != nil {
			return nil, err
		}
	}
	batch := make([]jobs.Job, len(takes))
	for i, t := range takes {
		provider := s.Queue.ProviderOf(kind, t.on.model)
		job := jobs.JobInput{Settings: t.settings, Prompt: t.prompt, Enhance: "off"}.Job(kind, provider)
		job.Model, job.History, job.Characters = t.on.model, t.history, characters.CharacterIDs(shots[i].Characters)
		if kind == "video" {
			job.ParentID, job.Action = &shots[i].Still, "animate"
		}
		if t.on.switched {
			job = s.Queue.Switched(job, "", "")
		}
		batch[i] = job
	}
	return batch, nil
}

// ClipLength is the lengths made by the model Shots makes clips on: the one named, or without one the
// account's default. It is nil while that isn't known, as when Radiance doesn't answer.
func (s Service) ClipLength(ctx context.Context, a accounts.Account, model string) *capability.VideoLength {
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
func (s Service) shotModel(ctx context.Context, a accounts.Account, entries []ModelEntry, kind, named string) (string, bool, error) {
	if named != "" && !settings.IsSpeed(named) {
		output := kind
		if kind == "edit" {
			output = "image"
		}
		id := modelID(entries, named)
		if s.Queue.ProviderOf(output, id) == provenance.ProviderCloud {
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
			if i := slices.IndexFunc(entries, func(e ModelEntry) bool { return e.Capabilities.StartFrame }); i >= 0 {
				return entries[i].ID, true, nil
			}
		}
	}
	return model, switched, err
}
