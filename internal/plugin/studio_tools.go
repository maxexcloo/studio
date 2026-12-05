package plugin

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"strings"

	"github.com/maxexcloo/studio/internal/store"
)

var ErrToolArguments = errors.New("invalid Studio tool arguments")

func schemaFor(properties, required string) json.RawMessage {
	return json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{` + properties + `},"required":[` + required + `]}`)
}

func (s Services) studioTools() map[string]Tool {
	byID := schemaFor(`"id":{"type":"integer"}`, `"id"`)
	tools := map[string]Tool{
		"generate":     {Generates: true, Mutates: true, Description: "Queue an image or video with a supplied prompt and model ID.", InputSchema: schemaFor(`"kind":{"type":"string"},"model":{"type":"string"},"prompt":{"type":"string"},"settings":{"type":"object"}`, `"kind","model","prompt"`), Call: s.generate},
		"job_status":   {Description: "Read one job's progress and result media links when ready.", InputSchema: byID, Call: s.status},
		"search_media": {Description: "Search your Studio gallery's prompts, titles and notes.", InputSchema: schemaFor(`"query":{"type":"string"}`, `"query"`), Call: s.search},
		"get_media":    {Description: "Read one of your items and return Studio media links.", InputSchema: byID, Call: s.details},
		"remix":        {Generates: true, Mutates: true, Description: "Generate a variation of your gallery item with an optional revised prompt and model.", InputSchema: schemaFor(`"id":{"type":"integer"},"prompt":{"type":"string"},"model":{"type":"string"},"settings":{"type":"object"}`, `"id"`), Call: s.remix},
	}
	maps.Copy(tools, s.managementTools())
	return tools
}

type gen struct {
	Kind, Model, Prompt string
	Settings            map[string]json.RawMessage
}

func (s Services) submit(ctx context.Context, a store.Account, g gen, parent *int64) (any, error) {
	switch g.Kind {
	case "image", "video", "cloud.image", "cloud.video":
	default:
		return nil, ErrToolArguments
	}
	if strings.TrimSpace(g.Model) == "" || strings.TrimSpace(g.Prompt) == "" || len(g.Prompt) > 16<<10 {
		return nil, ErrToolArguments
	}
	if g.Settings == nil {
		g.Settings = map[string]json.RawMessage{}
	}
	g.Settings["prompt"], _ = json.Marshal(g.Prompt)
	data, err := json.Marshal(g.Settings)
	if err != nil {
		return nil, err
	}
	job, err := s.Queue.Admit(ctx, a, store.Job{Kind: g.Kind, Model: g.Model, Request: data, ParentID: parent})
	if err != nil {
		return nil, err
	}
	return struct {
		store.Job
		URL string `json:"url"`
	}{job, fmt.Sprintf("/api/jobs/%d", job.ID)}, nil
}
func (s Services) generate(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args gen
	if json.Unmarshal(raw, &args) != nil {
		return nil, ErrToolArguments
	}
	return s.submit(ctx, a, args, nil)
}

func mediaResult(m store.Media) any {
	base := fmt.Sprintf("/api/media/%d", m.ID)
	return map[string]any{"media": m, "file": base + "/file", "thumbnail": base + "/thumb"}
}
func (s Services) status(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	id, err := parseID(raw)
	if err != nil {
		return nil, err
	}
	job, err := s.Store.Job(ctx, a.ID, id)
	if err != nil {
		return nil, err
	}
	results := []any{}
	for _, mediaID := range job.ResultIDs {
		m, err := s.Store.Media(ctx, a.ID, mediaID)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if m.DeletedAt == nil {
			results = append(results, mediaResult(m))
		}
	}
	return map[string]any{"job": job, "results": results}, nil
}

func (s Services) search(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct{ Query string }
	if json.Unmarshal(raw, &args) != nil || strings.TrimSpace(args.Query) == "" || len(args.Query) > 512 {
		return nil, ErrToolArguments
	}
	items, err := s.Store.Gallery(ctx, a.ID, store.GalleryFilter{Search: args.Query}, nil, 10)
	if err != nil {
		return nil, err
	}
	out := make([]any, 0, len(items))
	for _, m := range items {
		out = append(out, mediaResult(m))
	}
	return out, nil
}

func parseID(raw json.RawMessage) (int64, error) {
	var args struct{ ID int64 }
	if json.Unmarshal(raw, &args) != nil || args.ID <= 0 {
		return 0, ErrToolArguments
	}
	return args.ID, nil
}
func (s Services) details(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	id, err := parseID(raw)
	if err != nil {
		return nil, err
	}
	m, err := s.Store.Media(ctx, a.ID, id)
	if err != nil {
		return nil, err
	}
	if m.DeletedAt != nil {
		return nil, sql.ErrNoRows
	}
	return mediaResult(m), nil
}
func (s Services) remix(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		ID int64
		gen
	}
	if json.Unmarshal(raw, &args) != nil || args.ID <= 0 {
		return nil, ErrToolArguments
	}
	m, err := s.Store.Media(ctx, a.ID, args.ID)
	if err != nil {
		return nil, err
	}
	if m.DeletedAt != nil {
		return nil, sql.ErrNoRows
	}
	args.Kind = m.Kind
	if args.Model == "" {
		args.Model = m.Model
	}
	if strings.HasPrefix(args.Model, "grok-imagine-"+m.Kind) {
		args.Kind = "cloud." + m.Kind
	}
	if args.Model == m.Model {
		prior := map[string]json.RawMessage{}
		_ = json.Unmarshal(m.Params, &prior)
		delete(prior, "seed")
		maps.Copy(prior, args.Settings)
		args.Settings = prior
	}
	if args.Prompt == "" {
		args.Prompt = m.Prompt
	}
	return s.submit(ctx, a, args.gen, &m.ID)
}
