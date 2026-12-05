package dream

import (
	"context"
	"database/sql"
	"encoding/json"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (s *service) tools() map[string]plugin.Tool {
	return map[string]plugin.Tool{
		"list_dream_projects": {
			Description: "List your Studio Dream projects and briefs.",
			InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{"archived":{"type":"boolean"}}}`),
			Call:        s.projectListTool,
		},
		"save_dream_project": {
			Description: "Create or edit a Studio Dream project brief.",
			InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{"id":{"type":"integer","minimum":1},"version":{"type":"integer","minimum":1},"name":{"type":"string"},"brief":{"type":"object","additionalProperties":false,"properties":{"description":{"type":"string"},"styles":{"type":"string"},"avoid":{"type":"string"}},"required":["description"]},"enabled":{"type":"boolean"}},"required":["name","brief","enabled"]}`),
			Mutates:     true,
			Call:        s.projectSaveTool,
		},
		"list_dream_cards": {
			Description: "List the active cards in your Studio Dream deck.",
			InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{"kind":{"enum":["image","video"]},"after":{"type":"integer","minimum":0}}}`),
			Call:        s.cardListTool,
		},
	}
}

func (s *service) projectListTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	if !a.Access.Features["dream"] {
		return nil, store.ErrForbidden
	}
	var input struct{ Archived bool }
	if json.Unmarshal(raw, &input) != nil {
		return nil, plugin.ErrToolArguments
	}
	return s.listProjects(ctx, a.ID, input.Archived)
}

func (s *service) projectSaveTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	if !a.Access.Features["dream"] {
		return nil, store.ErrForbidden
	}
	var input struct {
		projectInput
		ID int64
	}
	if json.Unmarshal(raw, &input) != nil || input.ID < 0 {
		return nil, plugin.ErrToolArguments
	}
	return s.storeProject(ctx, a.ID, input.ID, input.projectInput, change{by: "chat"})
}

func (s *service) cardListTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	if !a.Access.Features["dream"] {
		return nil, store.ErrForbidden
	}
	var input struct {
		Kind  string
		After int64
	}
	if json.Unmarshal(raw, &input) != nil || input.Kind != "" && input.Kind != "image" && input.Kind != "video" || input.After < 0 {
		return nil, plugin.ErrToolArguments
	}
	var cards []card
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		cards, err = readCards(ctx, tx, a.ID, "active", input.Kind, 0, input.After, 20)
		return err
	})
	return cards, err
}
