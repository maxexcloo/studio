package civitai

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

func refID(model, version int64) string {
	if version > 0 {
		return "civitai:version:" + strconv.FormatInt(version, 10)
	}
	return "civitai:" + strconv.FormatInt(model, 10)
}

func isLora(modelType string) bool {
	return strings.EqualFold(modelType, "lora") || strings.EqualFold(modelType, "locon")
}

// weights is the version's model file Studio installs: the primary one, else the first.
func weights(v modelVersion) *modelFile {
	var file *modelFile
	for i := range v.Files {
		if f := &v.Files[i]; f.Type == "Model" && (file == nil || f.Primary && !file.Primary) {
			file = f
		}
	}
	return file
}

// loraID keys a LoRA version's Library record by the adapter its install puts in Radiance's
// lora-dir, the file without .safetensors; it is empty when Civitai lists no file.
func loraID(v modelVersion) string {
	if file := weights(v); file != nil {
		return strings.TrimSuffix(file.Name, ".safetensors")
	}
	return ""
}

// versionKey is the Library record that marks a version imported.
func versionKey(modelType string, model int64, v modelVersion) string {
	if isLora(modelType) {
		return loraID(v)
	}
	return refID(model, v.ID)
}

func modelURL(id int64) string {
	return fmt.Sprintf("https://civitai.com/models/%d", id)
}

// annotate marks imports on models and keeps only the version images at the rating
// levels asked for, which never exceed what the account may see.
func (s *service) annotate(ctx context.Context, account store.Account, models []model, levels int) error {
	keys := []string{}
	for i := range models {
		m := &models[i]
		m.Source = modelURL(m.ID)
		keys = append(keys, refID(m.ID, 0))
		for j := range m.Versions {
			v := &m.Versions[j]
			keys = append(keys, versionKey(m.Type, m.ID, *v))
			v.Images = slices.DeleteFunc(v.Images, func(image versionImage) bool {
				return levelBits(strings.Trim(string(image.NSFWLevel), `"`))&levels == 0
			})
			for k := range v.Images {
				v.Images[k].Thumbnail = thumbnail(v.Images[k].URL)
			}
		}
	}
	imported, err := library.ImportedReferences(ctx, s.Store, keys, account.Access.Features["uncensoredModels"])
	if err != nil {
		return err
	}
	for i := range models {
		m := &models[i]
		m.Imported = imported[refID(m.ID, 0)]
		for j := range m.Versions {
			v := &m.Versions[j]
			v.Imported = imported[versionKey(m.Type, m.ID, *v)]
			m.Imported = m.Imported || isLora(m.Type) && v.Imported
		}
	}
	return nil
}

type versionDetail struct {
	modelVersion
	ModelID int64 `json:"modelId"`
	Model   struct {
		Name string `json:"name"`
		Type string `json:"type"`
		NSFW *bool  `json:"nsfw"`
	} `json:"model"`
}

func (s *service) loadVersion(w http.ResponseWriter, r *http.Request, a store.Account) (versionDetail, bool) {
	var v versionDetail
	id, ok := plugin.PathID(w, r, "id", "Civitai version")
	if !ok {
		return v, false
	}
	if err := s.get(r.Context(), "/model-versions/"+strconv.FormatInt(id, 10), &v); err != nil {
		var upstream *remote.Error
		if errors.As(err, &upstream) && upstream.Status == 404 {
			plugin.Problem(w, 404, "Civitai version not found")
		} else {
			failed(w, err, "Could not load Civitai version")
		}
		return v, false
	}
	allowed := v.Model.NSFW != nil && !*v.Model.NSFW
	if v.ID != id || v.ModelID <= 0 || (!allowed && !a.Access.Features["uncensoredModels"]) {
		plugin.Problem(w, 404, "Civitai version not found")
		return v, false
	}
	return v, true
}

func (s *service) versionDetail(w http.ResponseWriter, r *http.Request, a store.Account) {
	v, ok := s.loadVersion(w, r, a)
	if !ok {
		return
	}
	id := versionKey(v.Model.Type, v.ModelID, v.modelVersion)
	imported, err := library.ImportedReferences(r.Context(), s.Store, []string{id}, a.Access.Features["uncensoredModels"])
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	v.Imported = imported[id]
	plugin.JSON(w, 200, v)
}
