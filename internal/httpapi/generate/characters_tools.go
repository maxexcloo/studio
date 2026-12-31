package generate

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/tools"
)

func (s services) characters(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action      string `json:"action"`
		Name        string `json:"name"`
		NewName     string `json:"new_name"`
		Appearance  string `json:"appearance"`
		Face        *int64 `json:"face"`
		Body        *int64 `json:"body"`
		Scene       *int64 `json:"scene"`
		Angle       *int64 `json:"angle"`
		Expressions *int64 `json:"expressions"`
		Turnaround  *int64 `json:"turnaround"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	switch args.Action {
	case "", "list":
		return s.Store.Characters.All(ctx, a.ID)
	case "cards":
		return prompts.Cards, nil
	case "save":
	default:
		return nil, plugin.Choose([]string{"list", "save", "cards"})
	}
	character, err := s.character(ctx, a, args.Name)
	if err != nil && !errors.Is(err, plugin.ErrToolArguments) {
		return nil, err
	}
	character.Name = strings.TrimSpace(cmp.Or(args.NewName, args.Name))
	if args.NewName != "" && character.ID == 0 {
		return nil, tools.Invalid("no character is named " + args.Name + "; characters lists them")
	}
	if appearance := strings.TrimSpace(args.Appearance); appearance != "" {
		character.Appearance = appearance
	}
	for _, picture := range []struct{ from, to *int64 }{{args.Face, &character.Face}, {args.Body, &character.Body}, {args.Scene, &character.Scene},
		{args.Angle, &character.Angle}, {args.Expressions, &character.Expressions}, {args.Turnaround, &character.Turnaround}} {
		if picture.from != nil {
			*picture.to = *picture.from
		}
	}
	if character.Name == "" || utf8.RuneCountInString(character.Name) > 80 || character.Appearance == "" || len(character.Appearance) > 2000 {
		return nil, tools.Invalid("give a name and an appearance within 2,000 characters")
	}
	saved, err := s.Store.Characters.SaveCharacter(ctx, a.ID, character)
	if errors.Is(err, characters.ErrCharacterName) || errors.Is(err, characters.ErrCharacterPicture) {
		return nil, plugin.ToolError{Message: err.Error()}
	}
	if err != nil {
		return nil, err
	}
	characters.CharacterSaved.Publish(s.Publish, a.ID, saved)
	return saved, nil
}

// character is the account's character of a name.
func (s services) character(ctx context.Context, a accounts.Account, name string) (characters.Character, error) {
	character, err := s.generation().Character(ctx, a, name)
	return character, tools.AsRefusal(err)
}

func (s services) deleteCharacter(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Name string `json:"name"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	character, err := s.character(ctx, a, args.Name)
	if err != nil {
		return nil, err
	}
	if err := s.Store.Characters.DeleteCharacter(ctx, a.ID, character.ID); err != nil {
		return nil, err
	}
	characters.CharacterDeleted.Publish(s.Publish, a.ID, events.RemovedID{ID: character.ID})
	return map[string]any{"deleted": character.Name}, nil
}
