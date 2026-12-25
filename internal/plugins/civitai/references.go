package civitai

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"path"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/text/runes"
	"golang.org/x/text/transform"
	"golang.org/x/text/unicode/norm"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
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
	return strings.EqualFold(modelType, "lora") || strings.EqualFold(modelType, "locon") || strings.EqualFold(modelType, "dora")
}

func isSafetensors(f *modelFile) bool {
	return strings.EqualFold(path.Ext(f.Name), ".safetensors") || strings.EqualFold(f.Metadata.Format, "SafeTensor")
}

func fileScore(f *modelFile) int {
	score := 0
	if isSafetensors(f) {
		score += 8
	}
	if f.PickleScan != "Danger" && f.VirusScan != "Danger" {
		score += 4
	}
	if f.Primary {
		score += 2
	}
	return score
}

// weights is the version's model file Studio installs: preferring a safe .safetensors file,
// primary over secondary, else the first Model file listed.
func weights(v modelVersion) *modelFile {
	var file *modelFile
	best := -1
	for i := range v.Files {
		f := &v.Files[i]
		if f.Type != "Model" {
			continue
		}
		if s := fileScore(f); s > best {
			file, best = f, s
		}
	}
	return file
}

// loraFile is the name a LoRA version's file installs under in Radiance's lora-dir: Civitai's
// file name where Radiance takes it, else the model's and version's names in ASCII letters, digits
// and spaces, the version left off a model name that already ends with it; it is empty when
// Civitai lists no file.
func loraFile(modelName string, v modelVersion) string {
	file := weights(v)
	switch {
	case file == nil:
		return ""
	case agent.LoRAName(file.Name):
		return file.Name
	}
	name, version := asciiWords(modelName), asciiWords(v.Name)
	if len(version) > len(name) || !strings.EqualFold(strings.Join(name[len(name)-len(version):], " "), strings.Join(version, " ")) {
		name = append(name, version...)
	}
	stem := radiance.Truncate(strings.Join(name, " "), 200)
	if stem == "" {
		stem = "Civitai " + strconv.FormatInt(v.ID, 10)
	}
	return stem + path.Ext(file.Name)
}

// asciiWords is a name's words in ASCII letters and digits, accents dropped.
func asciiWords(name string) []string {
	ascii, _, _ := transform.String(transform.Chain(norm.NFD, runes.Remove(runes.In(unicode.Mn))), name)
	return strings.FieldsFunc(ascii, func(r rune) bool { return r > unicode.MaxASCII || !unicode.IsLetter(r) && !unicode.IsDigit(r) })
}

// loraID keys a LoRA version's Library record by the adapter its install puts in Radiance's
// lora-dir, the file without .safetensors; it is empty when Civitai lists no file.
func loraID(modelName string, v modelVersion) string {
	return strings.TrimSuffix(loraFile(modelName, v), ".safetensors")
}

// versionKey is the Library record that marks a version imported.
func versionKey(modelType, modelName string, model int64, v modelVersion) string {
	if isLora(modelType) {
		return loraID(modelName, v)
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
	versionIDs := []int64{}
	for i := range models {
		m := &models[i]
		m.Source = modelURL(m.ID)
		keys = append(keys, refID(m.ID, 0))
		for j := range m.Versions {
			v := &m.Versions[j]
			keys = append(keys, versionKey(m.Type, m.Name, m.ID, *v))
			if isLora(m.Type) && v.ID > 0 {
				versionIDs = append(versionIDs, v.ID)
			}
			v.EarlyAccess = early(*v)
			if file := weights(*v); file != nil && !v.EarlyAccess && (!isLora(m.Type) || isSafetensors(file)) {
				file.Install = true
			}
			v.Images = slices.DeleteFunc(v.Images, func(image versionImage) bool {
				return levelBits(strings.Trim(string(image.NSFWLevel), `"`))&levels == 0
			})
			for k := range v.Images {
				v.Images[k].Thumbnail = thumbnail(v.Images[k].URL)
				if v.Images[k].ID == 0 {
					v.Images[k].ID = imageID(v.Images[k].URL)
				}
			}
		}
	}
	uncensored := account.Access.Features["uncensoredModels"]
	imported, err := library.ImportedReferences(ctx, s.Store, keys, uncensored)
	if err != nil {
		return err
	}
	byVersion, err := library.ImportedVersions(ctx, s.Store, versionIDs, uncensored)
	if err != nil {
		return err
	}
	for i := range models {
		m := &models[i]
		m.Imported = imported[refID(m.ID, 0)]
		for j := range m.Versions {
			v := &m.Versions[j]
			key := versionKey(m.Type, m.Name, m.ID, *v)
			if isLora(m.Type) && byVersion[v.ID] != "" {
				v.Imported = true
				v.LibraryID = byVersion[v.ID]
			} else {
				v.Imported = imported[key]
				if v.Imported && isLora(m.Type) {
					v.LibraryID = key
				}
			}
			m.Imported = m.Imported || isLora(m.Type) && v.Imported
		}
	}
	return nil
}

// imageID reads an image's ID from its address, which names the file by it; a model's own page
// lists its images without one.
func imageID(raw string) int64 {
	name := path.Base(raw)
	id, err := strconv.ParseInt(strings.TrimSuffix(name, path.Ext(name)), 10, 64)
	if err != nil || id < 0 {
		return 0
	}
	return id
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
		if upstream, ok := errors.AsType[*remote.Error](err); ok && upstream.Status == 404 {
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
