package tools

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// AsRefusal puts what generation refuses as a tool does: a request to mend as wrong arguments, marked
// with any rule that refused it, and a want of a model as an answer.
func AsRefusal(err error) error {
	if e, ok := errors.AsType[generation.Invalid](err); ok {
		if e.Rule != "" {
			return plugin.Ruled{Rule: e.Rule, Err: Invalid(e.Reason)}
		}
		return Invalid(e.Reason)
	}
	if e, ok := errors.AsType[generation.Unavailable](err); ok {
		return plugin.ToolError{Message: e.Message}
	}
	return err
}

func told[T any](value T, err error) (T, error) { return value, AsRefusal(err) }

// ResolveModel is the one answer to which model work of a role runs on, everywhere in Studio (generation.Service.ResolveModel).
func ResolveModel(ctx context.Context, s plugin.Services, a accounts.Account, role generation.Role, explicit string) (generation.Resolution, error) {
	return told(generation.Service{Services: s}.ResolveModel(ctx, a, role, explicit))
}

// Texts chooses and asks the text models an account writes with, its default as ResolveModel says.
func Texts(s plugin.Services) choosing.Writers {
	w := choosing.Writers{Assistant: s.Assistant, Radiance: s.Radiance,
		Default: func(ctx context.Context, a accounts.Account, own bool) (string, error) {
			if !own {
				return told(generation.Service{Services: s}.StudioText(ctx, a))
			}
			r, err := ResolveModel(ctx, s, a, generation.RoleText, "")
			return r.Model, err
		}}
	if s.Store != nil {
		w.Settings, w.Models = s.Store.Settings, s.Store.Models
	}
	if s.Cloud != nil {
		w.Cloud = choosing.Cloud{Models: s.Cloud.Models, Converse: s.Cloud.Converse}
	}
	return w
}

// EditModel is the account's own Edit Model, which an edit that names no model runs on in place of
// its picture's; empty where the account chose none.
func EditModel(ctx context.Context, s plugin.Services, a accounts.Account) (string, error) {
	return told(generation.Service{Services: s}.EditModel(ctx, a))
}

// MaskModel is the image model a masked edit of an item runs on: the account's edit model where it
// takes a mask, else the item's own, else the one Studio would pick among those that do.
func MaskModel(ctx context.Context, s plugin.Services, a accounts.Account, item items.Media) (string, error) {
	return told(generation.Service{Services: s}.MaskModel(ctx, a, item))
}

// Model is the ID Radiance serves for a generation model as an assistant named it, or why not,
// naming the listed models it resembles. A class (fast or quality) is the account's model for
// it; a cloud model, and no model, pass as given.
func Model(ctx context.Context, s plugin.Services, a accounts.Account, kind, model string) (string, error) {
	return told(generation.Service{Services: s}.Model(ctx, a, kind, model))
}

// GenerateModel is the ID of the model a generate call with these arguments runs on, the first
// where it names several, which Chat has loaded before the call.
func GenerateModel(ctx context.Context, s plugin.Services, a accounts.Account, raw json.RawMessage) (string, error) {
	var args generation.Request
	if err := plugin.Arguments(raw, &args); err != nil {
		return "", err
	}
	return told(generation.Service{Services: s}.ModelOf(ctx, a, args))
}

// NamedLoRAs are the LoRAs a tool names for a model, by the names it lists or those people see, refused where it
// doesn't take them; nil when it named no list, which leaves them as they would be.
func NamedLoRAs(ctx context.Context, s plugin.Services, a accounts.Account, model string, asked []generation.AskedLoRA) (*[]provenance.LoRA, error) {
	return told(generation.Service{Services: s}.NamedLoRAs(ctx, a, model, asked))
}

// WantedSettings refuses a model, family, LoRA, LoRA role, shape, resolution or broad trait the
// account's Taste marks never, so Chat and MCP enforce every Never rule Dream enforces.
func WantedSettings(ctx context.Context, s plugin.Services, a accounts.Account, model string, settings provenance.Settings, card capability.Set) error {
	return AsRefusal(generation.Service{Services: s}.WantedSettings(ctx, a, model, settings, card))
}

// WantedWords refuses words that name what the account's Taste never includes, for what Chat and MCP keep to
// make things from later, when it may be the person who runs it.
func WantedWords(ctx context.Context, s plugin.Services, a accounts.Account, words ...string) error {
	return AsRefusal(generation.Service{Services: s}.WantedWords(ctx, a, words...))
}

// WantedJobs is WantedSettings for jobs an assistant asks for whole, as a comparison's are, but not a person's.
func WantedJobs(ctx context.Context, s plugin.Services, a accounts.Account, batch []jobs.Job) error {
	return AsRefusal(generation.Service{Services: s}.WantedJobs(ctx, a, batch))
}

// Shots are the jobs that make each shot in the aspect, unqueued: all stills or all clips, on the
// model, or without one on the account's default, an edit model where a still's characters have
// pictures to follow. A clip's prompt is put in the format its model takes (domains.Writer.Clip). For Chat and MCP they keep to Taste's Always and Never rules, as generate does.
func Shots(ctx context.Context, s plugin.Services, a accounts.Account, model, aspect string, shots []generation.Shot) ([]jobs.Job, error) {
	return told(generation.Service{Services: s}.Shots(ctx, a, model, aspect, shots))
}

// Cast are the account's characters of these names.
func Cast(ctx context.Context, s plugin.Services, a accounts.Account, names []string) ([]characters.Character, error) {
	return told(generation.Service{Services: s}.Cast(ctx, a, names))
}
