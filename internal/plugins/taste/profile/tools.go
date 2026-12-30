package profile

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// AccountArgument is the argument an administrator's taste tools take to work on another account, as
// Administration › Users does.
const AccountArgument = `,"account":{"type":"integer","description":"An administrator's: another account's taste, by its ID from accounts."}`

func (s *Service) TasteTool(action string) func(context.Context, accounts.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
		var args struct {
			Account int64 `json:"account"`
		}
		if err := plugin.Arguments(raw, &args); err != nil {
			return nil, err
		}
		switch {
		case action == "refresh":
			return s.learnt.Refresh(ctx, a, plugin.None{})
		case args.Account != 0 && args.Account != a.ID:
			return s.ReadOwner(ctx, a, ownerNamed{args.Account})
		}
		return s.profile(ctx, a.ID)
	}
}

func tasteSide(cloud bool) string {
	traits := "loras, no-loras, local, uncensored, censored, fast or slow"
	if cloud {
		traits = "loras, no-loras, cloud, local, uncensored, censored, fast or slow"
	}
	return `{"type":"object","additionalProperties":false,"required":["text","refs"],"properties":{
"text":{"type":"string","description":"In the user's words."},
"refs":{"type":"array","description":"Picked refs by kind (roles: character/concept/edit/enhancer/motion/pose/speed/style; shapes: square/landscape/portrait; resolutions: up-to-1k/1k-1.5k/1.5k-2k/over-2k; traits: ` + traits + `).","items":{"type":"object","additionalProperties":false,"required":["kind","id"],"properties":{
"kind":{"type":"string",` + plugin.Enum(preferences.RefKinds...) + `},"id":{"type":"string"},
"always":{"type":"boolean","description":"Liked words and tags only: every prompt includes it."},
"never":{"type":"boolean","description":"Dislikes only: never include or use it, everywhere."}}}}}}`
}

func TasteEditSchema(chat, dream, cloud bool) string {
	side := tasteSide(cloud)
	var areas []string
	if chat {
		areas = append(areas, "chats")
	}
	if dream {
		areas = append(areas, "dream")
	}
	areas = append(areas, "suggestions", "writing")
	return `"likes":` + side + `,"dislikes":` + side + `,
"areas":{"type":"array","items":{"type":"string",` + plugin.Enum(areas...) + `},"description":"Where taste applies."},
` + preferences.NoteSchema(dream)
}

func (s *Service) EditTasteTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var edit struct {
		preferences.PreferenceEdit
		Note    *preferences.NoteAction `json:"note"`
		Account int64                   `json:"account"`
	}
	if err := plugin.Arguments(raw, &edit); err != nil {
		return nil, err
	}
	if edit.Account != 0 && edit.Account != a.ID {
		if edit.Note != nil {
			return nil, plugin.ToolError{Message: "Notes are the account's own; edit another account's likes, dislikes or areas"}
		}
		return s.EditOwner(ctx, a, ownerEdit{ownerNamed{edit.Account}, edit.PreferenceEdit})
	}
	if edit.Note != nil {
		if edit.Likes != nil || edit.Dislikes != nil || edit.Areas != nil {
			return nil, plugin.ToolError{Message: "Edit notes separately from likes, dislikes or areas"}
		}
		return s.preferences.NoteTool(ctx, a, *edit.Note)
	}
	return s.EditProfile(ctx, a, edit.PreferenceEdit)
}

func (s *Service) ResetTasteTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Ask        int64 `json:"ask"`
		Everything bool  `json:"everything"`
		Account    int64 `json:"account"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	switch {
	case args.Account != 0 && args.Account != a.ID:
		if args.Ask != 0 || args.Everything {
			return nil, plugin.ToolError{Message: "Another account's reset forgets only what Studio learnt: leave out ask and everything"}
		}
		return s.ResetOwner(ctx, a, ownerNamed{args.Account})
	case args.Ask != 0 && args.Everything:
		return nil, plugin.ToolError{Message: "Give ask or everything, not both"}
	case args.Ask != 0:
		return s.preferences.DismissAsk(ctx, a, preferences.AskNamed{ID: args.Ask})
	case args.Everything:
		return s.ClearProfile(ctx, a, plugin.None{})
	}
	return s.ResetLearnt(ctx, a, plugin.None{})
}

func (s *Service) RateLoRATool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Name   string `json:"name"`
		Rating string `json:"rating"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	args.Name = strings.TrimSpace(args.Name)
	if args.Name == "" {
		return nil, plugin.ToolError{Message: "Name the LoRA to rate"}
	}
	if args.Rating != "like" && args.Rating != "dislike" && args.Rating != "none" {
		return nil, plugin.ToolError{Message: "Choose like, dislike or none"}
	}
	valid := false
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		p, err := preferences.Read(ctx, tx, a.ID)
		if err != nil {
			return err
		}
		lora := taste.Ref{Kind: "loras", ID: args.Name}
		for _, side := range []*taste.Side{&p.Likes, &p.Dislikes} {
			side.Refs = slices.DeleteFunc(side.Refs, lora.Same)
		}
		switch args.Rating {
		case "like":
			p.Likes.Refs = append(p.Likes.Refs, lora)
		case "dislike":
			p.Dislikes.Refs = append(p.Dislikes.Refs, lora)
		}
		valid, err = preferences.Edit(ctx, tx, a.ID, preferences.PreferenceEdit{Likes: &p.Likes, Dislikes: &p.Dislikes})
		return err
	})
	if err != nil {
		return nil, err
	}
	if !valid {
		return nil, plugin.ToolError{Message: "Keep likes and dislikes within 100 entries each"}
	}
	plugin.TasteChanged.Publish(s.Publish, a.ID, plugin.TasteChange{Action: "preferences"})
	return s.profile(ctx, a.ID)
}
