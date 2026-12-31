package generate

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/voices"
	"github.com/maxexcloo/studio/internal/tools"
)

// savedVoices are the voices there are to clone: the account's own, and the starters it hasn't saved, by name.
type savedVoices struct {
	Voices   []voices.Voice `json:"voices"`
	Starters []string       `json:"starters"`
}

func voicesOf(ctx context.Context, s generation.Service, account int64) (savedVoices, error) {
	saved, err := s.Store.Voices.All(ctx, account)
	return savedVoices{saved, generation.StarterVoices(saved)}, err
}

func (a API) savedVoices(ctx context.Context, account accounts.Account, _ plugin.None) (savedVoices, error) {
	found, err := voicesOf(ctx, a.Generation, account.ID)
	return found, core.ItemError(err)
}

type voiceID struct {
	ID int64 `json:"-" path:"id" label:"voice"`
}

type voiceFields struct {
	Name  string `json:"name"`
	Media int64  `json:"media"`
	// Transcript is what the clip says; one left out is the words Studio made it from.
	Transcript string `json:"transcript,omitempty"`
}

type voiceForm struct {
	voiceID
	voiceFields
}

type starterVoice struct {
	Name string `json:"name"`
}

func (a API) createVoice(ctx context.Context, account accounts.Account, in voiceFields) (voices.Voice, error) {
	return a.saveVoice(ctx, account, voiceForm{voiceFields: in})
}

func (a API) saveVoice(ctx context.Context, account accounts.Account, in voiceForm) (voices.Voice, error) {
	saved, err := a.DB.Voices.Save(ctx, account.ID, voices.Voice{ID: in.ID, Name: in.Name, Media: in.Media, Transcript: in.Transcript})
	if err == nil {
		voices.VoiceSaved.Publish(a.Events.Publish, account.ID, saved)
	}
	return saved, voiceError(err)
}

// voiceError answers what a voice is refused for in words.
func voiceError(err error) error {
	switch {
	case errors.Is(err, voices.ErrName):
		return plugin.Refuse(409, err.Error())
	case refusedVoice(err):
		return plugin.InputError(err.Error())
	}
	return core.ItemError(err)
}

func refusedVoice(err error) bool {
	return errors.Is(err, voices.ErrClip) || errors.Is(err, voices.ErrForm) || errors.Is(err, voices.ErrName) || errors.Is(err, voices.ErrTranscript)
}

func (a API) addStarterVoice(ctx context.Context, account accounts.Account, in starterVoice) (voices.Voice, error) {
	saved, err := a.Generation.AddStarterVoice(ctx, account, in.Name)
	if err == nil {
		voices.VoiceSaved.Publish(a.Events.Publish, account.ID, saved)
	}
	if refusedVoice(err) {
		return saved, voiceError(err)
	}
	return saved, generationError(err)
}

func (a API) deleteVoice(ctx context.Context, account accounts.Account, in voiceID) (plugin.None, error) {
	err := a.DB.Voices.Delete(ctx, account.ID, in.ID)
	if err == nil {
		voices.VoiceDeleted.Publish(a.Events.Publish, account.ID, events.RemovedID{ID: in.ID})
	}
	return plugin.None{}, core.ItemError(err)
}

func (s services) voices(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action     string `json:"action"`
		Name       string `json:"name"`
		NewName    string `json:"new_name"`
		ID         int64  `json:"id"`
		Transcript string `json:"transcript"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	switch args.Action {
	case "", "list":
		return voicesOf(ctx, s.generation(), a.ID)
	case "save":
	default:
		return nil, plugin.Choose([]string{"list", "save"})
	}
	voice, err := s.voice(ctx, a, args.Name)
	if err != nil {
		if !errors.Is(err, plugin.ErrToolArguments) || args.NewName != "" {
			return nil, err
		}
		if args.ID == 0 {
			saved, err := s.generation().AddStarterVoice(ctx, a, args.Name)
			if err == nil {
				voices.VoiceSaved.Publish(s.Publish, a.ID, saved)
				return saved, nil
			}
			if _, refused := errors.AsType[generation.Invalid](err); refused {
				err = tools.Invalid("give the gallery ID of the audio to clone, or a starter's name from voices")
			}
			return nil, asVoiceRefusal(err)
		}
	}
	// Other audio says other words.
	if args.ID != 0 && args.ID != voice.Media {
		voice.Media, voice.Transcript = args.ID, ""
	}
	voice.Name, voice.Transcript = cmp.Or(args.NewName, args.Name), cmp.Or(args.Transcript, voice.Transcript)
	saved, err := s.Store.Voices.Save(ctx, a.ID, voice)
	if err != nil {
		return nil, asVoiceRefusal(err)
	}
	voices.VoiceSaved.Publish(s.Publish, a.ID, saved)
	return saved, nil
}

func asVoiceRefusal(err error) error {
	if refusedVoice(err) {
		return plugin.ToolError{Message: err.Error()}
	}
	return tools.AsRefusal(err)
}

// voice is the account's saved voice of a name.
func (s services) voice(ctx context.Context, a accounts.Account, name string) (voices.Voice, error) {
	voice, err := s.generation().Voice(ctx, a, name)
	return voice, tools.AsRefusal(err)
}

func (s services) deleteVoice(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Name string `json:"name"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	voice, err := s.voice(ctx, a, args.Name)
	if err != nil {
		return nil, err
	}
	if err := s.Store.Voices.Delete(ctx, a.ID, voice.ID); err != nil {
		return nil, err
	}
	voices.VoiceDeleted.Publish(s.Publish, a.ID, events.RemovedID{ID: voice.ID})
	return map[string]any{"deleted": voice.Name}, nil
}
