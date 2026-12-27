package civitai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"log/slog"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/remote"
)

// sourceStale is how long a LoRA's Civitai facts, or the lack of any, stand before the next lookup.
const sourceStale = 30 * 24 * time.Hour

var sha256Hex = regexp.MustCompile(`^[0-9a-fA-F]{64}$`)
var htmlTag = regexp.MustCompile(`<[^>]*>`)

// loraMetadata is what Civitai says of a LoRA, as the metadata file Radiance lists with it. The
// keys outside studio are ComfyUI-Lora-Manager's; studio holds what Studio's Library shows.
func (s *service) loraMetadata(ctx context.Context, v versionDetail, file *modelFile) map[string]any {
	var m model
	if err := s.get(ctx, "/models/"+strconv.FormatInt(v.ModelID, 10), &m); err != nil {
		m = model{}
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
	if text := plainText(m.Description); text != "" {
		studio["description"] = truncate(text, 1000)
	}
	if licence := licence(m); licence != "" {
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
		if image.Type != "video" && levelBits(strings.Trim(string(image.NSFWLevel), `"`))&^safeLevels == 0 && len(previews) < 4 {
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

// plainText is Civitai's HTML description as one line of text.
func plainText(description string) string {
	return strings.Join(strings.Fields(html.UnescapeString(htmlTag.ReplaceAllString(description, " "))), " ")
}

// marks are Civitai's HTML tags and the Markdown each becomes; any other tag is dropped.
var marks = []struct {
	tag *regexp.Regexp
	as  string
}{
	{regexp.MustCompile(`(?is)<a\s[^>]*href="(https?://[^"]*)"[^>]*>(.*?)</a>`), "[$2]($1)"},
	{regexp.MustCompile(`(?i)<h\d[^>]*>`), "\n\n### "},
	{regexp.MustCompile(`(?i)<li[^>]*>`), "\n- "},
	{regexp.MustCompile(`(?i)<br[^>]*>`), "\n"},
	{regexp.MustCompile(`(?i)</?(?:p|ul|ol|h\d|pre|blockquote)[^>]*>`), "\n\n"},
	{regexp.MustCompile(`(?i)\s*</?(?:strong|b)>\s*`), " ** "},
	{regexp.MustCompile(`(?i)\s*</?(?:em|i)>\s*`), " * "},
	{regexp.MustCompile(`(?i)</?code[^>]*>`), "`"},
}

// emphasis closes the gap a mark leaves inside its own pair: " ** bold ** " reads "**bold**".
var emphasis = regexp.MustCompile(`(\*{1,2}) ([^*\n]+?) (\*{1,2})`)

// markdown is Civitai's HTML description as Markdown: its paragraphs, headings, lists, links and emphasis.
func markdown(description string) string {
	for _, m := range marks {
		description = m.tag.ReplaceAllString(description, m.as)
	}
	description = emphasis.ReplaceAllString(html.UnescapeString(htmlTag.ReplaceAllString(description, "")), "$1$2$3")
	blocks := []string{}
	for block := range strings.SplitSeq(description, "\n\n") {
		lines := []string{}
		for line := range strings.SplitSeq(block, "\n") {
			if text := strings.Join(strings.Fields(line), " "); text != "" {
				lines = append(lines, text)
			}
		}
		if len(lines) > 0 {
			blocks = append(blocks, strings.Join(lines, "\n"))
		}
	}
	return strings.Join(blocks, "\n\n")
}

func truncate(text string, n int) string {
	if r := []rune(text); len(r) > n {
		return string(r[:n]) + "…"
	}
	return text
}

// licence says, in a line, the terms Civitai lists that limit a model's use.
func licence(m model) string {
	terms := []string{}
	if m.AllowNoCredit != nil && !*m.AllowNoCredit {
		terms = append(terms, "Credit required")
	}
	if noCommercial(m.AllowCommercialUse) {
		terms = append(terms, "No commercial use")
	}
	if m.AllowDerivatives != nil && !*m.AllowDerivatives {
		terms = append(terms, "No derivatives")
	}
	if m.AllowDifferentLicense != nil && !*m.AllowDifferentLicense {
		terms = append(terms, "Same licence")
	}
	return strings.Join(terms, " · ")
}

// noCommercial reads Civitai's commercial-use term, a list of uses (empty or "None" for none) or,
// on older models, a switch.
func noCommercial(raw json.RawMessage) bool {
	var uses []string
	if json.Unmarshal(raw, &uses) == nil {
		return string(raw) == "[]" || len(uses) == 1 && strings.EqualFold(uses[0], "None")
	}
	var allowed bool
	return json.Unmarshal(raw, &allowed) == nil && !allowed
}

// matchFiles gives each LoRA file in Radiance's lora-dir that has no recent lookup its Civitai
// facts, found by the file's SHA-256, and notes a miss so the file isn't looked up again until
// they go stale.
func (s *service) matchFiles(ctx context.Context) error {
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
		var v versionDetail
		err := s.get(ctx, "/model-versions/by-hash/"+hash, &v)
		upstream, _ := errors.AsType[*remote.Error](err)
		switch {
		case errors.Is(err, errBusy) || ctx.Err() != nil:
			return errors.Join(err, ctx.Err())
		case upstream != nil && upstream.Status == 404:
		case err != nil:
			slog.Warn("Studio could not look a LoRA up on Civitai", "file", file.Name, "error", err)
			continue
		default:
			found := &modelFile{Name: file.Name}
			found.Hashes.SHA256 = hash
			patch = s.loraMetadata(ctx, v, found)
		}
		if _, err := s.Agent.PatchLoRAMetadata(ctx, file.Name, patch); err != nil {
			slog.Warn("Studio could not save a LoRA's Civitai facts", "file", file.Name, "error", err)
		}
	}
	return nil
}
