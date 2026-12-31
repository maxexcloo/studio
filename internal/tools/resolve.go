package tools

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// The rest of Studio's tools choose models and check requests as generate does, through the
// functions here: generation's, with what it refuses put as a tool's refusal.

type services struct{ plugin.Services }

// generation is the domain the generation tools are adapters over.
func (s services) generation() generation.Service { return generation.Service{Services: s.Services} }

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

// LoRASchema is the tool argument that names LoRAs.
const LoRASchema = `"loras":{"type":"array","description":"The LoRAs it runs with, from the loras tool for the model; [] for none.","items":{"type":"object","additionalProperties":false,"properties":{"name":{"type":"string"},"strength":{"type":"number","description":"Omit for its Library default."}},"required":["name"]}}`

type (
	Batch = generation.Batch
	// LoRAArgument is a LoRA as a tool names it, at its Library strength unless it gives one.
	LoRAArgument = generation.AskedLoRA
	Resolution   = generation.Resolution
	Role         = generation.Role
	Shot         = generation.Shot
)

const (
	RoleImage = generation.RoleImage
	RoleText  = generation.RoleText
	RoleVideo = generation.RoleVideo
)

// WithGuides names the prompting guides whoever writes the prompts queued under ctx was given, each
// as guides.Texts gives a model's, in place of any named before.
func WithGuides(ctx context.Context, guides ...[]string) context.Context {
	return generation.WithGuides(ctx, guides...)
}

// WithTyped marks a call under ctx as the person's own run of it, whose prompts Taste's Always and
// Never words don't cover.
func WithTyped(ctx context.Context) context.Context { return generation.WithTyped(ctx) }

// Typed reports whether a person gave a call its prompts, in Studio's own screens or by running a
// chat's call themselves, rather than an assistant.
func Typed(ctx context.Context) bool { return generation.Typed(ctx) }

// ResolveModel is the one answer to which model work of a role runs on, everywhere in Studio (generation.Service.ResolveModel).
func ResolveModel(ctx context.Context, s plugin.Services, a accounts.Account, role Role, explicit string) (Resolution, error) {
	return told(services{s}.generation().ResolveModel(ctx, a, role, explicit))
}

// StudioText is the text model the account's work would take with none of its own chosen, which
// Settings names beside Default.
func StudioText(ctx context.Context, s plugin.Services, a accounts.Account) (string, error) {
	return told(services{s}.generation().StudioText(ctx, a))
}

// EditModel is the account's own Edit Model, which an edit that names no model runs on in place of
// its picture's; empty where the account chose none.
func EditModel(ctx context.Context, s plugin.Services, a accounts.Account) (string, error) {
	return told(services{s}.generation().EditModel(ctx, a))
}

// MaskModel is the image model a masked edit of an item runs on: the account's edit model where it
// takes a mask, else the item's own, else the one Studio would pick among those that do.
func MaskModel(ctx context.Context, s plugin.Services, a accounts.Account, item items.Media) (string, error) {
	return told(services{s}.generation().MaskModel(ctx, a, item))
}

// BestModels is Studio's own pick for each image and video class with none chosen, by its setting's
// key (models.image-fast), for Administration to name.
func BestModels(ctx context.Context, s plugin.Services, a accounts.Account) map[string]string {
	return services{s}.generation().BestModels(ctx, a)
}

// Model is the ID Radiance serves for a generation model as an assistant named it, or why not,
// naming the listed models it resembles. A class (fast or quality) is the account's model for
// it; a cloud model, and no model, pass as given.
func Model(ctx context.Context, s plugin.Services, a accounts.Account, kind, model string) (string, error) {
	return told(services{s}.generation().Model(ctx, a, kind, model))
}

// GenerateModel is the ID of the model a generate call with these arguments runs on, the first
// where it names several, for what Chat readies before the call: its scenes' guide and its model.
func GenerateModel(ctx context.Context, s plugin.Services, a accounts.Account, raw json.RawMessage) (string, error) {
	var args generation.Request
	if err := plugin.Arguments(raw, &args); err != nil {
		return "", err
	}
	return told(services{s}.generation().ModelOf(ctx, a, args))
}

// NamedLoRAs are the LoRAs a tool names for a model, refused where it doesn't take them; nil when it
// named no list, which leaves them as they would be.
func NamedLoRAs(ctx context.Context, s plugin.Services, model string, asked []LoRAArgument) (*[]provenance.LoRA, error) {
	return told(services{s}.generation().NamedLoRAs(ctx, model, asked))
}

// WantedSettings refuses a model, family, LoRA, LoRA role, shape, resolution or broad trait the
// account's Taste marks never, so Chat and MCP enforce every Never rule Dream enforces.
func WantedSettings(ctx context.Context, s plugin.Services, a accounts.Account, model string, settings provenance.Settings, card capability.Set) error {
	return AsRefusal(services{s}.generation().WantedSettings(ctx, a, model, settings, card))
}

// Shots are the jobs that make each shot in the aspect, unqueued: all stills or all clips, on the
// model, or without one on the account's default, an edit model where a still's characters have
// pictures to follow. A clip's prompt is put in the format its model takes (domains.Writer.Clip). For Chat and MCP they keep to Taste's Always and Never rules, as generate does.
func Shots(ctx context.Context, s plugin.Services, a accounts.Account, model, aspect string, shots []Shot) ([]jobs.Job, error) {
	return told(services{s}.generation().Shots(ctx, a, model, aspect, shots))
}

// ClipLength is the lengths made by the model Shots makes clips on: the one named, or without one the
// account's default. It is nil while that isn't known, as when Radiance doesn't answer.
func ClipLength(ctx context.Context, s plugin.Services, a accounts.Account, model string) *capability.VideoLength {
	return services{s}.generation().ClipLength(ctx, a, model)
}

// Cast are the account's characters of these names.
func Cast(ctx context.Context, s plugin.Services, a accounts.Account, names []string) ([]characters.Character, error) {
	return told(services{s}.generation().Cast(ctx, a, names))
}
