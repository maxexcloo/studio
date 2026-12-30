package loras

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/civitai/browse"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/remote"
)

// sourceStale is how long a LoRA's Civitai facts, or the lack of any, stand before the next lookup.
const sourceStale = 30 * 24 * time.Hour

var sha256Hex = regexp.MustCompile(`^[0-9a-fA-F]{64}$`)

// loraMetadata is what Civitai says of a LoRA, as the metadata file Radiance lists with it. The
// keys outside studio are ComfyUI-Lora-Manager's; studio holds what Studio's Library shows.
func (s *Service) loraMetadata(ctx context.Context, v browse.VersionDetail, file *browse.ModelFile) map[string]any {
	var m browse.Model
	if err := s.site.Get(ctx, "/models/"+strconv.FormatInt(v.ModelID, 10), &m); err != nil {
		m = browse.Model{}
	}
	civitai := map[string]any{"id": v.ID, "modelId": v.ModelID, "name": v.Name, "baseModel": v.BaseModel}
	if len(v.TrainedWords) > 0 {
		civitai["trainedWords"] = v.TrainedWords
	}
	studio := map[string]any{
		"source":    fmt.Sprintf("https://civitai.com/models/%d?modelVersionId=%d", v.ModelID, v.ID),
		"checkedAt": time.Now().UnixMilli(),
	}
	if m.Creator != nil {
		studio["creator"] = m.Creator.Username
	}
	if text := browse.PlainText(m.Description); text != "" {
		studio["description"] = browse.Truncate(text, 1000)
	}
	if licence := browse.Licence(m); licence != "" {
		studio["licence"] = licence
	}
	if m.NSFW || (v.Model.NSFW != nil && *v.Model.NSFW) {
		studio["nsfw"] = true
	}
	if len(m.Tags) > 0 {
		tags := make([]string, 0, min(len(m.Tags), 6))
		for _, tag := range m.Tags {
			if tag = strings.TrimSpace(tag); tag != "" && len(tags) < 6 {
				tags = append(tags, tag)
			}
		}
		if len(tags) > 0 {
			studio["tags"] = tags
		}
	}
	previews := []string{}
	for _, image := range v.Images {
		if image.Type != "video" && site.LevelBits(strings.Trim(string(image.NSFWLevel), `"`))&^site.SafeLevels == 0 && len(previews) < 4 {
			previews = append(previews, image.URL)
		}
	}
	if len(previews) > 0 {
		studio["previews"] = previews
	}
	metadata := map[string]any{
		"file_name": strings.TrimSuffix(file.Name, path.Ext(file.Name)), "model_name": v.Model.Name,
		"base_model": v.BaseModel, "from_civitai": true, "sha256": strings.ToLower(file.Hashes.SHA256),
		"civitai": civitai, "studio": studio,
	}
	if len(previews) > 0 {
		metadata["preview_url"] = previews[0]
	}
	return metadata
}

// matchFiles gives each LoRA file in Radiance's lora-dir that has no recent lookup its Civitai
// facts, found by the file's SHA-256, and notes a miss so the file isn't looked up again until
// they go stale.
func (s *Service) matchFiles(ctx context.Context) error {
	if s.Agent == nil {
		return nil
	}
	listing, err := s.Agent.List(ctx)
	if err != nil {
		return err
	}
	for _, file := range listing.Files {
		if file.Directory != "loras" || !strings.HasSuffix(file.Name, ".safetensors") {
			continue
		}
		var known struct {
			SHA256 string `json:"sha256"`
			Studio struct {
				CheckedAt int64 `json:"checkedAt"`
			} `json:"studio"`
		}
		_ = json.Unmarshal(file.Metadata, &known)
		if time.Since(time.UnixMilli(known.Studio.CheckedAt)) < sourceStale {
			continue
		}
		hash := known.SHA256
		if !sha256Hex.MatchString(hash) {
			if hash, err = s.Agent.Checksum(ctx, "loras", "", file.Name); err != nil {
				slog.Warn("Studio could not read a LoRA's checksum", "file", file.Name, "error", err)
				continue
			}
		}
		hash = strings.ToLower(hash)
		patch := map[string]any{"sha256": hash, "studio": map[string]any{"checkedAt": time.Now().UnixMilli()}}
		var v browse.VersionDetail
		err := s.site.Get(ctx, "/model-versions/by-hash/"+hash, &v)
		upstream, _ := errors.AsType[*remote.Error](err)
		switch {
		case errors.Is(err, site.ErrBusy) || ctx.Err() != nil:
			return errors.Join(err, ctx.Err())
		case upstream != nil && upstream.Status == 404:
		case err != nil:
			slog.Warn("Studio could not look a LoRA up on Civitai", "file", file.Name, "error", err)
			continue
		default:
			found := &browse.ModelFile{Name: file.Name}
			found.Hashes.SHA256 = hash
			patch = s.loraMetadata(ctx, v, found)
		}
		if _, err := s.Agent.PatchLoRAMetadata(ctx, file.Name, patch); err != nil {
			slog.Warn("Studio could not save a LoRA's Civitai facts", "file", file.Name, "error", err)
		}
	}
	return nil
}
