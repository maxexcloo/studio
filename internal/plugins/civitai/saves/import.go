package saves

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"strconv"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/browse"
	"github.com/maxexcloo/studio/internal/plugins/civitai/madewith"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// ImportMedia saves a Civitai image or video's original to the account's Uploads with what made
// it, its prompt and negative prompt, and who posted it, so the gallery can recreate it and say
// where it came from.
func (s *Service) ImportMedia(ctx context.Context, a accounts.Account, in browse.MediaRef) (items.Media, error) {
	record, err := s.browse.FindMedia(ctx, a, in.ID)
	if err != nil {
		return items.Media{}, err
	}
	body, _, err := media.Fetch(ctx, s.site.Download, record.URL)
	if refused, ok := errors.AsType[media.ImportError](err); ok {
		return items.Media{}, plugin.Refuse(refused.Status, refused.Message)
	}
	if err != nil {
		return items.Media{}, plugin.Refuse(502, "Could not fetch the media")
	}
	input, err := media.Upload(body, a.ID, "", provenance.Origin{Kind: "civitai", Ref: record.Source, Detail: record.Username})
	if err == nil && input.Record.Kind != record.Kind {
		input.Body.Close()
		err = media.ErrMediaType
	}
	if err != nil {
		return items.Media{}, plugin.Refuse(502, "Civitai did not return supported media")
	}
	var made madewith.Generation
	from, _ := s.browse.MadeWith(ctx, a, record)
	if from != nil {
		made = *from
	}
	// The settings suit the model that made it, not Studio's, so they stay facts of the source.
	source := map[string]any{"source": record.Source, "author": record.Username}
	if from != nil {
		source["metadata"] = cmp.Or(made.Tool, "Civitai")
		source["model_name"] = made.Model
		source["generation"] = made
	}
	metadata, _ := json.Marshal(source)
	settings := provenance.Settings{Negative: made.Negative}
	if seed, err := strconv.ParseUint(made.Seed, 10, 64); err == nil {
		settings.Seed = (*provenance.Seed)(&seed)
	}
	input.Record.Prompt, input.Record.SourceMetadata, input.Record.Settings = made.Prompt, metadata, settings
	// A post's images and videos join one run, as Reddit's do.
	if record.PostID > 0 {
		set, err := s.Store.Items.NamedSet(ctx, a.ID, "civitai", strconv.FormatInt(record.PostID, 10))
		if err != nil {
			input.Body.Close()
			return items.Media{}, err
		}
		input.Record.SetID = &set
	}
	saved, err := s.Media.Ingest(ctx, browse.IngestKey(a.ID, record.ID), input)
	if refused, ok := errors.AsType[media.ImportError](err); ok {
		return items.Media{}, plugin.Refuse(refused.Status, refused.Message)
	}
	if err != nil {
		return saved, err
	}
	plugin.SavesChanged.Publish(s.Publish, a.ID, plugin.Saves{Site: "civitai", Items: []plugin.Save{{Key: strconv.FormatInt(record.ID, 10), Kind: saved.Kind, MediaID: saved.ID}}})
	return plugin.BringLike(ctx, s.Services, a.ID, saved, "SELECT 1 FROM civitai_bookmarks WHERE account_id=? AND kind='media' AND id=?", a.ID, record.ID)
}

// Imported is what became of one image or video a tool imports among several.
type Imported struct {
	ID int64 `json:"id"`
	// MediaID is the gallery item, 0 when Error says why there is none.
	MediaID int64  `json:"mediaId,omitempty"`
	Error   string `json:"error,omitempty"`
}

// ImportSeveral imports images and videos three at a time, as the screen does, so one that fails
// doesn't stop the rest.
func (s *Service) ImportSeveral(ctx context.Context, a accounts.Account, ids []int64) []Imported {
	out := make([]Imported, len(ids))
	plugin.Each(len(ids), func(i int) {
		out[i].ID = ids[i]
		saved, err := s.ImportMedia(ctx, a, browse.MediaRef{ID: ids[i]})
		if err != nil {
			out[i].Error = "Couldn't import"
			if refused, ok := errors.AsType[plugin.ToolError](err); ok {
				out[i].Error = refused.Message
			}
			return
		}
		out[i].MediaID = saved.ID
	})
	return out
}
