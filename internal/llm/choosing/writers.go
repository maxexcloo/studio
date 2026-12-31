package choosing

import (
	"context"
	"encoding/json"
	"errors"
	"slices"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/settings"
)

var (
	ErrModel       = errors.New("Choose an available text model")
	ErrUnavailable = errors.New("No text model is free right now")
	ErrNoVision    = errors.New("No text model can read this image")
	// ErrCloudOut is a cloud assistant model that is out or not set, so a Radiance model writes.
	ErrCloudOut = errors.New("the cloud assistant model is out")
)

// Writers has the text model an account's work names, or its default, write for it, with whichever stands in
// where that one isn't ready, is out or refuses.
type Writers struct {
	Assistant *Assistant
	Radiance  *radiance.Client
	Settings  *settings.Store
	Models    *models.Store
	Cloud     Cloud
	// Default is the text model of an account's work that names none, which may be a preset's ID: its own, or
	// without own what it would be with none of its own chosen.
	Default func(ctx context.Context, a accounts.Account, own bool) (string, error)
}

// Cloud is how the cloud's text models are listed and asked, nil without a gateway.
type Cloud struct {
	Models   func(ctx context.Context) ([]radiance.Model, error)
	Converse func(ctx context.Context, model string, messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string)) (radiance.ChatMessage, error)
}

// own is the text model the account's writing goes to before Studio's (Assistant.Prefers).
func (w Writers) own(ctx context.Context, a accounts.Account) Choice {
	return w.Assistant.Prefers(ctx, w.Radiance, w.Settings, w.Models, a)
}

// ownOut reports whether err is an outage of the account's own model, which then rests so Studio's writes.
func (w Writers) ownOut(ctx context.Context, a accounts.Account, model string, err error) bool {
	return err != nil && ctx.Err() == nil && w.own(ctx, a).ID == model && w.Assistant.Rest(model, err)
}

// Model is the chat model an ID names, or a preset's with the preset, where the account may use it. A
// preset whose own model is gone comes to its fallback.
func (w Writers) Model(ctx context.Context, a accounts.Account, id string) (Choice, error) {
	if id == "" {
		return Choice{}, ErrModel
	}
	if settings.IsPreset(id) {
		p, err := w.preset(ctx, a, id)
		if err != nil {
			return Choice{}, err
		}
		m, err := w.Model(ctx, a, p.Model)
		if errors.Is(err, ErrModel) && p.FallbackModel != "" {
			p = p.Backup()
			m, err = w.Model(ctx, a, p.Model)
		}
		m.Preset = p
		return m, err
	}
	if modelnames.IsCloud(id) {
		models, err := w.CloudModels(ctx, a)
		if err != nil {
			return Choice{}, err
		}
		m, err := ChatModel(models, id)
		return Choice{Model: m}, err
	}
	models, err := w.Radiance.Catalogue(ctx, w.Models, a)
	if err != nil {
		return Choice{}, err
	}
	m, err := ChatModel(models, id)
	return Choice{Model: m}, err
}

func (w Writers) preset(ctx context.Context, a accounts.Account, id string) (*asking.Preset, error) {
	p, err := w.Settings.Preset(ctx, a, id)
	if errors.Is(err, settings.ErrPreset) {
		err = ErrModel
	}
	return &asking.Preset{ID: id, ChatPreset: p}, err
}

// ModelID is the model an ID names itself or as a preset, or "" for a preset the account can't use.
func (w Writers) ModelID(ctx context.Context, a accounts.Account, id string) string {
	if !settings.IsPreset(id) {
		return id
	}
	p, err := w.preset(ctx, a, id)
	if err != nil {
		return ""
	}
	return p.Model
}

// CloudModels lists the Cloud plugin's chat models the account may use: none without cloud model
// access, and uncensored ones only with uncensored model access.
func (w Writers) CloudModels(ctx context.Context, a accounts.Account) ([]radiance.Model, error) {
	if w.Cloud.Models == nil || !a.Access.Features["cloudModels"] {
		return nil, nil
	}
	listed, err := w.Cloud.Models(ctx)
	if err != nil {
		return nil, err
	}
	var restricted *models.Restricted
	if !a.Access.Features["uncensoredModels"] {
		restricted, err = w.Models.RestrictedModels(ctx)
		if err != nil {
			return nil, err
		}
	}
	return slices.DeleteFunc(slices.Clone(listed), func(m radiance.Model) bool {
		return restricted.Has(m.ID)
	}), nil
}

// Chat answers with a cloud model through the Cloud plugin's gateway, else with Radiance.
func (w Writers) Chat(ctx context.Context, model string, messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string)) (radiance.ChatMessage, error) {
	if settings.IsPreset(model) {
		return radiance.ChatMessage{}, ErrModel
	}
	if !modelnames.IsCloud(model) {
		return asking.Ask(ctx, w.Radiance, model, messages, tools, delta)
	}
	if w.Cloud.Converse == nil {
		return radiance.ChatMessage{}, ErrModel
	}
	return w.Cloud.Converse(ctx, model, messages, tools, delta)
}

// ChatModel is the chat model of models an ID names.
func ChatModel(models []radiance.Model, id string) (radiance.Model, error) {
	for _, m := range models {
		if m.ID == id && m.Capabilities.Chat {
			return m, nil
		}
	}
	return radiance.Model{}, ErrModel
}

// TextModel is the chat model named, or the account's default one (Default), which may be a
// preset's ID.
func (w Writers) TextModel(ctx context.Context, a accounts.Account, model string) (string, error) {
	if model != "" && !settings.IsSpeed(model) {
		return model, nil
	}
	return w.Default(ctx, a, true)
}

// Name names the Radiance model id as the picker does, or by its ID read as words when
// Radiance or the Library can't say.
func (w Writers) Name(ctx context.Context, id string) string {
	model := radiance.Model{ID: id}
	if raw, err := w.Radiance.Models(ctx); err == nil {
		var catalogue struct{ Data []radiance.Model }
		if json.Unmarshal(raw, &catalogue) == nil {
			if i := slices.IndexFunc(catalogue.Data, func(m radiance.Model) bool { return m.ID == id }); i >= 0 {
				model = catalogue.Data[i]
			}
		}
	}
	return radiance.NameOfCard(ctx, w.Models, id, model)
}
