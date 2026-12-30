package mcp

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"io"
	"math"
	"strings"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

const maxBase64Upload = 20 << 20

func (s *service) tools() map[string]plugin.Tool {
	return map[string]plugin.Tool{
		"upload_link": {Title: "Upload Link", MCPOnly: true, Call: s.uploadLink,
			InputSchema: plugin.Schema(`"upload":{"type":"string","description":"An earlier link's upload, for the media ID of the file it took."}`, ""),
			Description: "Issue a single-use link, valid for 15 minutes, where the user can upload an image or video into their gallery from their browser. Give the user the link and wait. Or, given an earlier link's upload, read the media ID of the file it took."},
		"upload": {Title: "Upload", MCPOnly: true, Mutates: true, Call: s.uploadBase64,
			InputSchema: plugin.Schema(`
"content_base64":{"type":"string","description":"The file, base64-encoded or as a data: URL, up to 20 MB."},
"filename":{"type":"string","description":"The file's name, which becomes its title."}`, `"content_base64"`),
			Description: "Add an image (such as PNG, JPEG, WebP, GIF or AVIF) or a video (MP4 or WebM) the user attached to their gallery, up to 20 MB. Returns its media ID for references."},
		"handover": {Title: "Handover", MCPOnly: true, Call: s.handover,
			InputSchema: plugin.Schema(`"summary":{"type":"string","maxLength":12000,"description":"What the chat did and decided, for the next one."}`, `"summary"`),
			Description: "Close a long chat for a fresh one: returns your summary with the user's latest Studio jobs and their result links, which carry over by id."},
	}
}

func (s *service) uploadBase64(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Content  string `json:"content_base64"`
		Filename string `json:"filename"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	content := strings.TrimSpace(args.Content)
	if _, data, ok := strings.Cut(content, ";base64,"); ok && strings.HasPrefix(content, "data:") {
		content = data
	}
	if len(content) > base64.StdEncoding.EncodedLen(maxBase64Upload) {
		return nil, plugin.ToolError{Message: "Send the file as base64 of at most 20 MB"}
	}
	data, err := base64.StdEncoding.DecodeString(content)
	if err != nil || len(data) == 0 || len(data) > maxBase64Upload {
		return nil, plugin.ToolError{Message: "Send the file as base64 of at most 20 MB"}
	}
	p, _ := ctx.Value(authKey{}).(principal)
	input, err := media.Upload(io.NopCloser(bytes.NewReader(data)), a.ID, args.Filename, provenance.Origin{Kind: "upload", Detail: p.client})
	if err != nil {
		return nil, plugin.ToolError{Message: "Upload an image or video"}
	}
	item, err := s.Media.Ingest(ctx, "mcp:"+rand.Text(), input)
	if err != nil {
		return nil, err
	}
	return plugin.MediaLinks(item), nil
}

func (s *service) handover(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Summary string `json:"summary"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if len(args.Summary) > 12000 {
		return nil, plugin.ToolError{Message: "Keep the summary under 12,000 characters"}
	}
	jobs, err := s.Store.Jobs.ListJobs(ctx, a.ID, 0, math.MaxInt64, 12)
	if err != nil {
		return nil, err
	}
	var allIDs []int64
	for _, job := range jobs {
		allIDs = append(allIDs, job.ResultIDs...)
	}
	byID, err := s.Store.Items.MediaByID(ctx, a.ID, allIDs)
	if err != nil {
		return nil, err
	}
	recent := []any{}
	for _, job := range jobs {
		results := []any{}
		for _, id := range job.ResultIDs {
			item, ok := byID[id]
			if !ok {
				continue
			}
			results = append(results, plugin.MediaLinks(item))
		}
		recent = append(recent, map[string]any{"id": job.ID, "status": job.Status, "model": job.Model, "prompt": job.Prompt, "results": results})
	}
	return map[string]any{"summary": args.Summary, "studioJobs": recent,
		"note": "Paste this into the new chat. Job and media ids and their links carry over."}, nil
}
