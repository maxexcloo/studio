package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

type generateArgs struct {
	Model    string
	Prompt   string
	ParentID *int64
	Settings map[string]json.RawMessage
}

var errInput = errors.New("invalid Studio tool arguments")

func toolSchema(properties string, required string) json.RawMessage {
	return json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{` + properties + `},"required":[` + required + `]}`)
}

func (s *service) tools() map[string]plugin.Tool {
	generateSchema := toolSchema(`"model":{"type":"string"},"prompt":{"type":"string"},"parentId":{"type":"integer"},"settings":{"type":"object"}`, `"model","prompt"`)
	promptSchema := toolSchema(`"model":{"type":"string"},"prompt":{"type":"string"}`, `"model","prompt"`)
	return map[string]plugin.Tool{
		"generate_image": {Description: "Queue an image when the user asks to generate it.", InputSchema: generateSchema, Call: s.generate("image")},
		"generate_video": {Description: "Queue a video when the user asks to generate it.", InputSchema: generateSchema, Call: s.generate("video")},
		"search_gallery": {Description: "Search the current account's gallery for matching prompts, titles and notes.", InputSchema: toolSchema(`"query":{"type":"string"}`, `"query"`), Call: s.search},
		"open_media":     {Description: "Open one gallery item by ID and return its metadata and Studio links.", InputSchema: toolSchema(`"id":{"type":"integer"}`, `"id"`), Call: s.open},
		"rewrite_prompt": {Description: "Enhance a generation prompt while preserving its intent.", InputSchema: promptSchema, Call: s.writer("Rewrite this media-generation prompt with concrete details. Preserve the subject and every stated requirement. Return only the rewritten prompt in American English.")},
		"suggest_prompt": {Description: "Suggest focused alternatives for a generation prompt.", InputSchema: promptSchema, Call: s.writer("Suggest three distinct, concrete improvements the user could choose for this media-generation prompt. Do not apply them automatically. Write in American English.")},
	}
}

func (s *service) generate(kind string) func(context.Context, store.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
		var args generateArgs
		if json.Unmarshal(raw, &args) != nil || strings.TrimSpace(args.Model) == "" || strings.TrimSpace(args.Prompt) == "" || len(args.Prompt) > 16<<10 {
			return nil, errInput
		}
		if args.Settings == nil {
			args.Settings = map[string]json.RawMessage{}
		}
		args.Settings["prompt"], _ = json.Marshal(args.Prompt)
		body, err := json.Marshal(args.Settings)
		if err != nil {
			return nil, err
		}
		job, err := s.Queue.Admit(ctx, a, store.Job{Kind: kind, Model: args.Model, Request: body, ParentID: args.ParentID})
		if err != nil {
			return nil, err
		}
		return map[string]any{"id": job.ID, "status": job.Status, "url": fmt.Sprintf("/api/jobs/%d", job.ID)}, nil
	}
}

type mediaLink struct {
	ID        int64   `json:"id"`
	Kind      string  `json:"kind"`
	Title     string  `json:"title"`
	Prompt    string  `json:"prompt"`
	File      string  `json:"file"`
	Thumbnail string  `json:"thumbnail"`
	Width     int     `json:"width"`
	Height    int     `json:"height"`
	Duration  float64 `json:"duration"`
}

func link(m store.Media) mediaLink {
	path := fmt.Sprintf("/api/media/%d", m.ID)
	prompt := m.Prompt
	if len(prompt) > 4096 {
		end := 4096
		for !utf8.RuneStart(prompt[end]) {
			end--
		}
		prompt = prompt[:end]
	}
	return mediaLink{m.ID, m.Kind, m.Title, prompt, path + "/file", path + "/thumb", m.Width, m.Height, m.Duration}
}
func (s *service) search(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct{ Query string }
	if json.Unmarshal(raw, &args) != nil || strings.TrimSpace(args.Query) == "" || len(args.Query) > 512 {
		return nil, errInput
	}
	items, err := s.Store.Gallery(ctx, a.ID, store.GalleryFilter{Search: args.Query}, nil, 10)
	if err != nil {
		return nil, err
	}
	result := make([]mediaLink, 0, len(items))
	for _, m := range items {
		result = append(result, link(m))
	}
	return result, nil
}
func (s *service) open(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct{ ID int64 }
	if json.Unmarshal(raw, &args) != nil || args.ID <= 0 {
		return nil, errInput
	}
	m, err := s.Store.Media(ctx, a.ID, args.ID)
	if err != nil {
		return nil, err
	}
	if m.DeletedAt != nil {
		return nil, errors.New("media moved to Trash")
	}
	return link(m), nil
}

func (s *service) writer(instruction string) func(context.Context, store.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
		if !a.Access.Features["promptAssistant"] {
			return nil, store.ErrForbidden
		}
		var args struct{ Model, Prompt string }
		if json.Unmarshal(raw, &args) != nil || strings.TrimSpace(args.Prompt) == "" || len(args.Prompt) > 16<<10 {
			return nil, errInput
		}
		if _, err := s.model(ctx, a, args.Model); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
		defer cancel()
		result, err := s.Radiance.Chat(ctx, args.Model, []radiance.ChatMessage{{Role: "system", Content: instruction}, {Role: "user", Content: args.Prompt}}, nil, nil)
		if err != nil {
			return nil, err
		}
		return map[string]string{"text": result.Content}, nil
	}
}
