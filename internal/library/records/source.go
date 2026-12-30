package records

import (
	"encoding/json"
	"strings"
)

// LatestVersion is the newest Civitai version of a LoRA's model, as the last update check found it.
type LatestVersion struct {
	VersionID int64  `json:"versionId"`
	Name      string `json:"name"`
	CheckedAt int64  `json:"checkedAt"`
}

// FirstOf is the first value that says something, without the spaces around it.
func FirstOf(values ...string) string {
	for _, v := range values {
		if v = strings.TrimSpace(v); v != "" {
			return v
		}
	}
	return ""
}

// Source is what Civitai says of an installed LoRA, read from the metadata file beside it, where
// Studio's Civitai plugin keeps it. Only the file's facts the Library shows are read.
type Source struct {
	URL          string   `json:"url"`
	ModelID      int64    `json:"modelId,omitempty"`
	VersionID    int64    `json:"versionId,omitempty"`
	Name         string   `json:"name,omitempty"`
	Version      string   `json:"version,omitempty"`
	BaseModel    string   `json:"baseModel,omitempty"`
	Creator      string   `json:"creator,omitempty"`
	Description  string   `json:"description,omitempty"`
	Licence      string   `json:"licence,omitempty"`
	TriggerWords []string `json:"triggerWords,omitempty"`
	Tags         []string `json:"tags,omitempty"`
	Uncensored   bool     `json:"uncensored,omitempty"`
	Previews     []string `json:"previews,omitempty"`
	// CheckedAt is when Civitai was last asked, in Unix milliseconds.
	CheckedAt int64 `json:"checkedAt"`
}

// SourceOf reads a LoRA's metadata file, nil when it says nothing of where the
// file is from or what it is.
func SourceOf(raw json.RawMessage) *Source {
	var m struct {
		Name      string `json:"model_name"`
		BaseModel string `json:"base_model"`
		Civitai   struct {
			ID           int64    `json:"id"`
			ModelID      int64    `json:"modelId"`
			Name         string   `json:"name"`
			BaseModel    string   `json:"baseModel"`
			TrainedWords []string `json:"trainedWords"`
		} `json:"civitai"`
		Studio struct {
			Source      string   `json:"source"`
			Creator     string   `json:"creator"`
			Description string   `json:"description"`
			Licence     string   `json:"licence"`
			Tags        []string `json:"tags"`
			NSFW        bool     `json:"nsfw"`
			Previews    []string `json:"previews"`
			CheckedAt   int64    `json:"checkedAt"`
		} `json:"studio"`
	}
	if json.Unmarshal(raw, &m) != nil || m.Studio.Source == "" && m.Studio.Description == "" && !m.Studio.NSFW {
		return nil
	}
	return &Source{URL: m.Studio.Source, ModelID: m.Civitai.ModelID, VersionID: m.Civitai.ID, Name: m.Name,
		Version: m.Civitai.Name, BaseModel: FirstOf(m.Civitai.BaseModel, m.BaseModel), Creator: m.Studio.Creator,
		Description: m.Studio.Description, Licence: m.Studio.Licence, TriggerWords: m.Civitai.TrainedWords,
		Tags: m.Studio.Tags, Uncensored: m.Studio.NSFW, Previews: m.Studio.Previews, CheckedAt: m.Studio.CheckedAt}
}
