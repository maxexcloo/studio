package radiance

import (
	"encoding/json"
	"slices"
	"strings"
)

func isMediaCard(m Model) bool {
	c := m.Capabilities
	return c.Image || c.ImageEdit || c.Video || c.ImageUpscale || c.Mask || c.Audio || c.AudioKind != ""
}

func isTextCard(m Model) bool {
	c := m.Capabilities
	return c.Chat || c.AudioInput || c.Embedding || c.Rerank
}

// mergeModels combines media models from radiance.url with text and embedding models from
// radiance.text-url. Plain OpenAI-compatible text servers that omit Radiance's state or
// capabilities fields are normalised so Studio treats their models as resident chat or embedding models.
// The list is whole when both servers listed something.
func mergeModels(mediaRaw, textRaw json.RawMessage) (models json.RawMessage, whole bool, err error) {
	var mediaEnv, textEnv struct {
		Data []json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(mediaRaw, &mediaEnv); err != nil {
		return nil, false, err
	}
	if err := json.Unmarshal(textRaw, &textEnv); err != nil {
		return nil, false, err
	}
	merged := make([]json.RawMessage, 0, len(mediaEnv.Data)+len(textEnv.Data))
	seen := map[string]bool{}
	for _, entry := range mediaEnv.Data {
		var m Model
		if json.Unmarshal(entry, &m) != nil || m.ID == "" {
			continue
		}
		if isTextCard(m) && !isMediaCard(m) {
			continue
		}
		merged = append(merged, entry)
		seen[m.ID] = true
	}
	for _, entry := range textEnv.Data {
		card, id, ok := normaliseTextCard(entry)
		if !ok || seen[id] {
			continue
		}
		merged = append(merged, card)
		seen[id] = true
	}
	models, err = json.Marshal(struct {
		Object string            `json:"object"`
		Data   []json.RawMessage `json:"data"`
	}{Object: "list", Data: merged})
	return models, len(mediaEnv.Data) > 0 && len(textEnv.Data) > 0, err
}

func normaliseTextCard(entry json.RawMessage) (json.RawMessage, string, bool) {
	var m Model
	var fields map[string]json.RawMessage
	if json.Unmarshal(entry, &m) != nil || json.Unmarshal(entry, &fields) != nil || m.ID == "" || fields == nil {
		return nil, "", false
	}
	if isMediaCard(m) {
		return nil, "", false
	}
	changed := false
	// Plain OpenAI-compatible servers (llama.cpp, vLLM, Ollama) omit Radiance's state and
	// capabilities; default their listed models to resident and infer capabilities.
	if m.State == "" {
		fields["state"] = json.RawMessage(`"resident"`)
		changed = true
		if present(fields["capabilities"]) == nil {
			caps := inferTextCapabilities(m.ID, fields)
			if raw, err := json.Marshal(caps); err == nil {
				fields["capabilities"] = raw
			}
		}
	}
	if m.MaxModelLen == 0 {
		if ctxLen, ok := fields["context_length"]; ok {
			fields["max_model_len"] = ctxLen
			changed = true
		}
	}
	if !changed {
		return entry, m.ID, true
	}
	out, err := json.Marshal(fields)
	if err != nil {
		return nil, "", false
	}
	return out, m.ID, true
}

func inferTextCapabilities(id string, fields map[string]json.RawMessage) map[string]bool {
	var arch struct {
		InputModalities  []string `json:"input_modalities"`
		OutputModalities []string `json:"output_modalities"`
	}
	if raw, ok := fields["architecture"]; ok {
		_ = json.Unmarshal(raw, &arch)
	}
	caps := map[string]bool{}
	if slices.Contains(arch.InputModalities, "image") {
		caps["image"] = true
	}
	if slices.Contains(arch.InputModalities, "file") {
		caps["documents"] = true
	}
	switch {
	case slices.Equal(arch.OutputModalities, []string{"embeddings"}):
		caps["embedding"] = true
	case len(arch.OutputModalities) > 0:
		if slices.Equal(arch.OutputModalities, []string{"text"}) {
			caps["chat"] = true
			caps["tools"] = true
		}
	case strings.Contains(strings.ToLower(id), "embed"):
		caps["embedding"] = true
	default:
		caps["chat"] = true
		caps["tools"] = true
	}
	return caps
}
