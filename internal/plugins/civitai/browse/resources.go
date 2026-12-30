package browse

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/provenance"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/store"
)

const MaxResources = 20

// usedResource names the model an item was made with and says whether Library has it.
type usedResource struct {
	// Ref is the version ID or file hash asked for.
	Ref       string `json:"ref"`
	ModelID   int64  `json:"modelId"`
	VersionID int64  `json:"versionId"`
	Name      string `json:"name"`
	Version   string `json:"version"`
	Type      string `json:"type"`
	BaseModel string `json:"baseModel"`
	Imported  bool   `json:"imported"`
	LibraryID string `json:"libraryId,omitempty"`
	// Triggers are the words its version says call it.
	Triggers []string `json:"triggers,omitempty"`
	// Description is what its LoRA's page says of it, as Library keeps it.
	Description string `json:"description,omitempty"`
}

type ResourceRefs struct {
	Versions []string `json:"-" query:"version"`
	Hashes   []string `json:"-" query:"hash"`
}

type resourceList struct {
	Items []usedResource `json:"items"`
}

// Resources names the model versions an image or video used, by version ID or file hash, four
// lookups at a time. Those Civitai doesn't know, or the account may not see, are left out.
func (s *Service) Resources(ctx context.Context, a store.Account, in ResourceRefs) (resourceList, error) {
	ids, ok := parseIDs(in.Versions)
	if !ok {
		return resourceList{}, plugin.ToolError{Message: "Choose valid Civitai version IDs"}
	}
	refs := ids
	paths := map[string]string{}
	for _, id := range ids {
		paths[id] = "/model-versions/" + id
	}
	for _, hash := range in.Hashes {
		if !provenance.FileHash.MatchString(hash) {
			return resourceList{}, plugin.ToolError{Message: "Choose valid file hashes"}
		}
		if paths[hash] == "" {
			refs = append(refs, hash)
			paths[hash] = "/model-versions/by-hash/" + strings.ToUpper(hash)
		}
	}
	if len(refs) > MaxResources {
		refs = refs[:MaxResources]
	}
	found, err := s.lookUp(ctx, refs, paths)
	if err != nil {
		return resourceList{}, site.Failed(err, "Could not name the models used")
	}
	items, keys, versionIDs := []usedResource{}, []string{}, []int64{}
	for i, v := range found {
		if v.ID <= 0 || ((v.Model.NSFW == nil || *v.Model.NSFW) && !a.Access.Features["uncensoredModels"]) {
			continue
		}
		key := versionKey(v.Model.Type, v.Model.Name, v.ModelID, v.ModelVersion)
		keys = append(keys, key)
		if provenance.IsLora(v.Model.Type) {
			versionIDs = append(versionIDs, v.ID)
		}
		items = append(items, usedResource{Ref: refs[i], ModelID: v.ModelID, VersionID: v.ID, Name: v.Model.Name,
			Version: v.Name, Type: v.Model.Type, BaseModel: v.BaseModel, LibraryID: key, Triggers: v.TrainedWords})
	}
	uncensored := a.Access.Features["uncensoredModels"]
	imported, err := library.ImportedReferences(ctx, s.Store, keys, uncensored)
	if err != nil {
		return resourceList{}, err
	}
	byVersion, err := library.ImportedVersions(ctx, s.Store, versionIDs, uncensored)
	if err != nil {
		return resourceList{}, err
	}
	for i := range items {
		if provenance.IsLora(items[i].Type) && byVersion[items[i].VersionID] != "" {
			items[i].Imported = true
			items[i].LibraryID = byVersion[items[i].VersionID]
			continue
		}
		items[i].Imported = imported[items[i].LibraryID]
		if !items[i].Imported || !provenance.IsLora(items[i].Type) {
			items[i].LibraryID = ""
		}
	}
	s.describe(ctx, items)
	return resourceList{items}, nil
}

// describe adds what each LoRA's page says of it, read together; without an answer they go without.
func (s *Service) describe(ctx context.Context, items []usedResource) {
	var ids []string
	for _, item := range items {
		if provenance.IsLora(item.Type) {
			ids = append(ids, strconv.FormatInt(item.ModelID, 10))
		}
	}
	// The account may already see each of these, so mature ones are asked for too.
	records, err := s.site.GetByIDs(ctx, "/models", url.Values{"nsfw": {"true"}}, ids)
	if err != nil {
		return
	}
	for _, record := range records {
		var m Model
		if json.Unmarshal(record, &m) != nil {
			continue
		}
		for i := range items {
			if provenance.IsLora(items[i].Type) && items[i].ModelID == m.ID {
				items[i].Description = Truncate(PlainText(m.Description), 1000)
			}
		}
	}
}

// lookUp reads the versions refs name at paths, four at a time; one Civitai doesn't know is empty.
func (s *Service) lookUp(ctx context.Context, refs []string, paths map[string]string) ([]VersionDetail, error) {
	found := make([]VersionDetail, len(refs))
	failures := make([]error, len(refs))
	var lookups sync.WaitGroup
	places := make(chan struct{}, 4)
	for i, ref := range refs {
		lookups.Go(func() {
			places <- struct{}{}
			defer func() { <-places }()
			if failures[i] = s.site.Get(ctx, paths[ref], &found[i]); site.NotFound(failures[i]) {
				failures[i] = nil
			}
		})
	}
	lookups.Wait()
	return found, errors.Join(failures...)
}

// named is an item's resources with the names, versions and base models Civitai gives them, those that
// prove to be one file as one, and whether Civitai answered for all it was asked. Those it can't name
// stay as they are, and one the account may not see keeps only what the item says of it.
func (s *Service) named(ctx context.Context, a store.Account, list []provenance.Resource) ([]provenance.Resource, bool) {
	var refs []string
	paths := map[string]string{}
	for _, r := range list[:min(len(list), MaxResources)] {
		if ref := strconv.FormatInt(r.VersionID, 10); r.VersionID > 0 && paths[ref] == "" {
			refs = append(refs, ref)
			paths[ref] = "/model-versions/" + ref
		} else if r.VersionID == 0 && provenance.FileHash.MatchString(r.Hash) {
			ref := strings.ToUpper(r.Hash)
			if paths[ref] == "" {
				refs = append(refs, ref)
				paths[ref] = "/model-versions/by-hash/" + ref
			}
		}
	}
	found, err := s.lookUp(ctx, refs, paths)
	out := slices.Clone(list)
	for i := range out {
		r := &out[i]
		j := slices.IndexFunc(found, func(v VersionDetail) bool { return v.ID > 0 && v.ID == r.VersionID })
		if j < 0 && r.VersionID == 0 && r.Hash != "" {
			j = slices.IndexFunc(refs, func(ref string) bool { return strings.EqualFold(ref, r.Hash) })
		}
		if j < 0 || found[j].ID == 0 {
			// A file without a hash is one of the versions found where it bears the name of one's file.
			j = slices.IndexFunc(found, func(v VersionDetail) bool {
				return r.VersionID == 0 && v.ID > 0 && slices.ContainsFunc(v.Files, func(f ModelFile) bool {
					return strings.EqualFold(media.FileTitle(f.Name), r.Name)
				})
			})
		}
		if j < 0 {
			continue
		}
		v := found[j]
		r.VersionID, r.Type = v.ID, v.Model.Type
		if (v.Model.NSFW != nil && !*v.Model.NSFW) || a.Access.Features["uncensoredModels"] {
			r.Name, r.ModelID, r.Version, r.BaseModel = v.Model.Name, v.ModelID, v.Name, v.BaseModel
		}
	}
	// A checkpoint the post names by version alone is the file left without a version, one for one.
	unpaired := map[int64]bool{}
	for i, r := range out {
		if provenance.IsCheckpoint(r.Type) && list[i].VersionID > 0 && list[i].Name == "" && list[i].Hash == "" {
			unpaired[r.VersionID] = true
		}
	}
	for i, r := range out {
		if list[i].VersionID == 0 {
			delete(unpaired, r.VersionID)
		}
	}
	out = slices.DeleteFunc(provenance.Merged(out), func(r provenance.Resource) bool {
		if r.VersionID > 0 || !provenance.IsCheckpoint(r.Type) || len(unpaired) == 0 {
			return false
		}
		for id := range unpaired {
			delete(unpaired, id)
			break
		}
		return true
	})
	return out, err == nil
}
