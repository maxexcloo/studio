package library

import "encoding/json"

// Source is what Civitai says of an installed LoRA, read from the metadata file beside it, where
// Studio's Civitai plugin keeps it. Only the file's facts the Library shows are read.
type Source struct {
	URL          string   `json:"url"`
	Name         string   `json:"name,omitempty"`
	Version      string   `json:"version,omitempty"`
	BaseModel    string   `json:"baseModel,omitempty"`
	Creator      string   `json:"creator,omitempty"`
	Description  string   `json:"description,omitempty"`
	Licence      string   `json:"licence,omitempty"`
	TriggerWords []string `json:"triggerWords,omitempty"`
	Previews     []string `json:"previews,omitempty"`
	// CheckedAt is when Civitai was last asked, in Unix milliseconds.
	CheckedAt int64 `json:"checkedAt"`
}

// sourceOf reads a LoRA's metadata file, nil when Civitai has no record of the file.
func sourceOf(raw json.RawMessage) *Source {
	var m struct {
		Name    string `json:"model_name"`
		Civitai struct {
			Name         string   `json:"name"`
			BaseModel    string   `json:"baseModel"`
			TrainedWords []string `json:"trainedWords"`
		} `json:"civitai"`
		Studio struct {
			Source      string   `json:"source"`
			Creator     string   `json:"creator"`
			Description string   `json:"description"`
			Licence     string   `json:"licence"`
			Previews    []string `json:"previews"`
			CheckedAt   int64    `json:"checkedAt"`
		} `json:"studio"`
	}
	if json.Unmarshal(raw, &m) != nil || m.Studio.Source == "" {
		return nil
	}
	return &Source{URL: m.Studio.Source, Name: m.Name, Version: m.Civitai.Name, BaseModel: m.Civitai.BaseModel,
		Creator: m.Studio.Creator, Description: m.Studio.Description, Licence: m.Studio.Licence,
		TriggerWords: m.Civitai.TrainedWords, Previews: m.Studio.Previews, CheckedAt: m.Studio.CheckedAt}
}
