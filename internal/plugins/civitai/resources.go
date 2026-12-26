package civitai

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

const maxResources = 20

// fileHash is a file's hash as tools write it into an image: the first ten characters or more.
var fileHash = regexp.MustCompile(`^[0-9a-fA-F]{8,64}$`)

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

type resourceRefs struct {
	Versions []string `json:"-" query:"version"`
	Hashes   []string `json:"-" query:"hash"`
}

type resourceList struct {
	Items []usedResource `json:"items"`
}

// resources names the model versions an image or video used, by version ID or file hash, four
// lookups at a time. Those Civitai doesn't know, or the account may not see, are left out.
func (s *service) resources(ctx context.Context, a store.Account, in resourceRefs) (resourceList, error) {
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
		if !fileHash.MatchString(hash) {
			return resourceList{}, plugin.ToolError{Message: "Choose valid file hashes"}
		}
		if paths[hash] == "" {
			refs = append(refs, hash)
			paths[hash] = "/model-versions/by-hash/" + strings.ToUpper(hash)
		}
	}
	if len(refs) > maxResources {
		refs = refs[:maxResources]
	}
	found, err := s.lookUp(ctx, refs, paths)
	if err != nil {
		return resourceList{}, failed(err, "Could not name the models used")
	}
	items, keys, versionIDs := []usedResource{}, []string{}, []int64{}
	for i, v := range found {
		if v.ID <= 0 || ((v.Model.NSFW == nil || *v.Model.NSFW) && !a.Access.Features["uncensoredModels"]) {
			continue
		}
		key := versionKey(v.Model.Type, v.Model.Name, v.ModelID, v.modelVersion)
		keys = append(keys, key)
		if isLora(v.Model.Type) {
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
		if isLora(items[i].Type) && byVersion[items[i].VersionID] != "" {
			items[i].Imported = true
			items[i].LibraryID = byVersion[items[i].VersionID]
			continue
		}
		items[i].Imported = imported[items[i].LibraryID]
		if !items[i].Imported || !isLora(items[i].Type) {
			items[i].LibraryID = ""
		}
	}
	s.describe(ctx, items)
	return resourceList{items}, nil
}

// describe adds what each LoRA's page says of it, read together; without an answer they go without.
func (s *service) describe(ctx context.Context, items []usedResource) {
	var ids []string
	for _, item := range items {
		if isLora(item.Type) {
			ids = append(ids, strconv.FormatInt(item.ModelID, 10))
		}
	}
	// The account may already see each of these, so mature ones are asked for too.
	records, err := s.getByIDs(ctx, "/models", url.Values{"nsfw": {"true"}}, ids)
	if err != nil {
		return
	}
	for _, record := range records {
		var m model
		if json.Unmarshal(record, &m) != nil {
			continue
		}
		for i := range items {
			if isLora(items[i].Type) && items[i].ModelID == m.ID {
				items[i].Description = truncate(plainText(m.Description), 1000)
			}
		}
	}
}

// lookUp reads the versions refs name at paths, four at a time; one Civitai doesn't know is empty.
func (s *service) lookUp(ctx context.Context, refs []string, paths map[string]string) ([]versionDetail, error) {
	found := make([]versionDetail, len(refs))
	failures := make([]error, len(refs))
	var lookups sync.WaitGroup
	places := make(chan struct{}, 4)
	for i, ref := range refs {
		lookups.Go(func() {
			places <- struct{}{}
			defer func() { <-places }()
			if failures[i] = s.get(ctx, paths[ref], &found[i]); notFound(failures[i]) {
				failures[i] = nil
			}
		})
	}
	lookups.Wait()
	return found, errors.Join(failures...)
}

// named is an item's resources with the names, versions and base models Civitai gives them, for an
// import to keep; those it can't name now stay as they are.
func (s *service) named(ctx context.Context, list []resource) []resource {
	var refs []string
	paths := map[string]string{}
	for _, r := range list[:min(len(list), maxResources)] {
		if ref := strconv.FormatInt(r.VersionID, 10); r.VersionID > 0 && paths[ref] == "" {
			refs = append(refs, ref)
			paths[ref] = "/model-versions/" + ref
		} else if r.VersionID == 0 && fileHash.MatchString(r.Hash) {
			ref := strings.ToUpper(r.Hash)
			if paths[ref] == "" {
				refs = append(refs, ref)
				paths[ref] = "/model-versions/by-hash/" + ref
			}
		}
	}
	found, _ := s.lookUp(ctx, refs, paths)
	out := slices.Clone(list)
	for i := range out {
		for j, v := range found {
			if v.ID <= 0 {
				continue
			}
			if (out[i].VersionID > 0 && v.ID == out[i].VersionID) ||
				(out[i].VersionID == 0 && out[i].Hash != "" && strings.EqualFold(refs[j], out[i].Hash)) {
				out[i].VersionID = v.ID
				out[i].Name, out[i].Type, out[i].Version, out[i].BaseModel = v.Model.Name, v.Model.Type, v.Name, v.BaseModel
				break
			}
		}
	}
	return out
}
