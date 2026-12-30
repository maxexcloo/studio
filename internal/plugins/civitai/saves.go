package civitai

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// maxSavedPrompt is the most of a prompt a bookmark keeps, well past what any model reads.
const maxSavedPrompt = 20_000

// maxSavedResource bounds a resource's names, longer than Civitai lets any be.
const maxSavedResource = 1000

// savedMedia is an image or video as it was when liked, which its bookmark keeps.
type savedMedia struct {
	Kind string `json:"kind"`
	URL  string `json:"url"`
	// Width and Height are its pixels, 0 when unknown.
	Width  int `json:"width,omitempty"`
	Height int `json:"height,omitempty"`
	// Prompt is what it was generated from alone, without the tags a bookmark's own prompt adds.
	Prompt    string     `json:"prompt,omitempty"`
	Resources []resource `json:"resources,omitempty"`
}

func savedFrom(record item) *savedMedia {
	m := &savedMedia{Kind: record.Kind, URL: record.URL, Width: record.Width, Height: record.Height}
	if record.Generation != nil {
		m.Prompt, m.Resources = record.Generation.Prompt, record.Generation.Resources
	}
	return m.tidy()
}

// tidy bounds what a bookmark keeps, which may be a browser's word for it, or is nil where it is no
// image or video: only Civitai's own files are ever fetched for it.
func (m *savedMedia) tidy() *savedMedia {
	if m == nil || m.Kind != "image" && m.Kind != "video" {
		return nil
	}
	out := *m
	if !strings.HasPrefix(out.URL, imageHost) || len(out.URL) > 2048 {
		out.URL = ""
	}
	out.Prompt = truncate(out.Prompt, maxSavedPrompt)
	out.Width, out.Height = max(out.Width, 0), max(out.Height, 0)
	out.Resources = slices.DeleteFunc(slices.Clone(out.Resources), func(r resource) bool {
		return len(r.Name)+len(r.Type)+len(r.Hash)+len(r.Version)+len(r.BaseModel) > maxSavedResource
	})
	out.Resources = out.Resources[:min(len(out.Resources), maxResources)]
	return &out
}

func keepMedia(ctx context.Context, tx *sql.Tx, account, id int64, m *savedMedia) error {
	if m == nil {
		return nil
	}
	raw, err := json.Marshal(m)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "UPDATE civitai_bookmarks SET media=? WHERE account_id=? AND kind='media' AND id=?", string(raw), account, id)
	return err
}

// shareLiked tells other parts of the images and videos just liked, asking Civitai for any that came
// without their details. One Civitai doesn't answer for stays liked, and is told of when it is imported.
func (s *service) shareLiked(ctx context.Context, a store.Account, liked []bookmarkEdit) {
	var missing []int64
	for _, each := range liked {
		if each.Media == nil {
			missing = append(missing, each.ID)
		}
	}
	found := s.savedMedia(ctx, a, missing)
	if len(found) > 0 {
		if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
			for id, m := range found {
				if err := keepMedia(ctx, tx, a.ID, id, m); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			slog.Warn("Could not keep what liked Civitai media showed", "account", a.ID, "error", err)
		}
	}
	saves := plugin.Saves{Site: "civitai"}
	for _, each := range liked {
		if m := each.Media; m != nil {
			saves.Items = append(saves.Items, plugin.Save{Key: strconv.FormatInt(each.ID, 10), Kind: m.Kind})
		} else if m := found[each.ID]; m != nil {
			saves.Items = append(saves.Items, plugin.Save{Key: strconv.FormatInt(each.ID, 10), Kind: m.Kind})
		}
	}
	if len(saves.Items) > 0 {
		plugin.SavesChanged.Publish(s.Publish, a.ID, saves)
	}
}

// savedMedia reads images and videos from Civitai in batches, as a bookmark keeps them; those it
// doesn't answer for are left out.
func (s *service) savedMedia(ctx context.Context, a store.Account, ids []int64) map[int64]*savedMedia {
	out := map[int64]*savedMedia{}
	if len(ids) == 0 {
		return out
	}
	rawIDs := make([]string, len(ids))
	for i, id := range ids {
		rawIDs[i] = strconv.FormatInt(id, 10)
	}
	levels, _ := ratingLevels("", a)
	records, err := s.getByIDs(ctx, "/images", mediaQuery(url.Values{}, levels), rawIDs)
	if err != nil {
		slog.Warn("Could not read Civitai media", "account", a.ID, "items", len(ids), "error", err)
		return out
	}
	for _, record := range s.readItems(records, "", levels) {
		if m := savedFrom(record); m != nil {
			out[record.ID] = m
		}
	}
	return out
}

// saved reads an image or video the account liked or imported: how it was made from its import, which
// read its file too, and else as its bookmark kept it, else from Civitai.
func (s *service) saved(ctx context.Context, a store.Account, key string) (plugin.Saved, error) {
	id, err := strconv.ParseInt(key, 10, 64)
	if err != nil {
		return plugin.Saved{}, err
	}
	kept, err := s.imported(ctx, a, id)
	if err != nil {
		return plugin.Saved{}, err
	}
	if kept == nil {
		if kept, err = s.bookmarked(ctx, a, id); err != nil {
			return plugin.Saved{}, err
		}
	}
	loras, err := s.installedLoRAs(ctx, a, *kept)
	if err != nil {
		return plugin.Saved{}, err
	}
	out := plugin.Saved{Kind: kept.Kind, Prompt: kept.Prompt, LoRAs: loras}
	if kept.Width > 0 && kept.Height > 0 {
		out.Shape = float64(kept.Width) / float64(kept.Height)
	}
	if kept.URL != "" {
		out.Picture = s.picture(kept.URL)
	}
	return out, nil
}

// imported is how an imported image or video was made, as its import kept it, or nil when it was not
// imported. The gallery holds its picture.
func (s *service) imported(ctx context.Context, a store.Account, id int64) (*savedMedia, error) {
	key := ingestKey(a.ID, id)
	found, err := s.Store.IngestedMedia(ctx, a.ID, []string{key})
	if err != nil || found[key] == 0 {
		return nil, err
	}
	item, err := s.Store.Media(ctx, a.ID, found[key])
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var source struct {
		Generation generation `json:"generation"`
	}
	_ = json.Unmarshal(item.SourceMetadata, &source)
	return &savedMedia{Kind: item.Kind, Width: item.Width, Height: item.Height, Prompt: item.Prompt, Resources: source.Generation.Resources}, nil
}

// bookmarked is a liked image or video as its bookmark kept it, else as Civitai lists it now.
func (s *service) bookmarked(ctx context.Context, a store.Account, id int64) (*savedMedia, error) {
	var raw string
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT media FROM civitai_bookmarks WHERE account_id=? AND kind='media' AND id=?", a.ID, id).Scan(&raw)
	})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if raw == "" {
		record, err := s.findMedia(ctx, a, id)
		if err != nil {
			return nil, err
		}
		if m := savedFrom(record); m != nil {
			return m, nil
		}
		return nil, sql.ErrNoRows
	}
	kept := &savedMedia{}
	return kept, json.Unmarshal([]byte(raw), kept)
}

// installedLoRAs are the Library's LoRAs an item was made with, as far as its versions and file hashes say;
// one Civitai can't name just now is left out.
func (s *service) installedLoRAs(ctx context.Context, a store.Account, m savedMedia) ([]string, error) {
	var refs resourceRefs
	var versions []int64
	for _, r := range m.Resources {
		switch {
		case r.VersionID > 0:
			versions = append(versions, r.VersionID)
		case fileHash.MatchString(r.Hash):
			refs.Hashes = append(refs.Hashes, r.Hash)
		}
	}
	found, err := library.ImportedVersions(ctx, s.Store, versions, a.Access.Features["uncensoredModels"])
	if err != nil {
		return nil, err
	}
	var out []string
	add := func(id string) {
		if id != "" && !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	for _, version := range versions {
		add(found[version])
	}
	if len(refs.Hashes) > 0 {
		named, err := s.resources(ctx, a, refs)
		if err != nil {
			slog.Warn("Could not name the LoRAs of saved Civitai media", "account", a.ID, "error", err)
		}
		for _, each := range named.Items {
			if each.Imported {
				add(each.LibraryID)
			}
		}
	}
	return out, nil
}
