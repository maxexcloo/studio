package civitai

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/library"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

type reference struct {
	ID     string `json:"id"`
	Kind   string `json:"kind"`
	Source string `json:"source"`
}

func refID(model, version int64) string {
	if version > 0 {
		return "civitai:version:" + strconv.FormatInt(version, 10)
	}
	return "civitai:" + strconv.FormatInt(model, 10)
}

func modelURL(id int64) string {
	return fmt.Sprintf("https://civitai.com/models/%d", id)
}

func (s *service) saveReference(ctx context.Context, m model, version int64) (reference, error) {
	kind := "profiles"
	if strings.EqualFold(m.Type, "lora") || strings.EqualFold(m.Type, "locon") {
		kind = "loras"
	}
	source := modelURL(m.ID)
	if version > 0 {
		source += "?modelVersionId=" + strconv.FormatInt(version, 10)
	}
	result := reference{ID: refID(m.ID, version), Kind: kind, Source: source}
	data, err := json.Marshal(map[string]any{"source": source, "civitai": m, "versionId": version})
	if err != nil {
		return result, err
	}
	ref := library.Entry{Kind: kind, ID: result.ID, Name: m.Name, Uncensored: m.NSFW, Data: data}
	return result, library.Import(ctx, s.Store, []library.Entry{ref})
}

func (s *service) publishImport(ctx context.Context, kind, id string) {
	if recipients, err := s.Store.AccessRecipients(ctx, 0, "*"); err == nil {
		for _, account := range recipients {
			s.Publish(account, "imported", map[string]string{"kind": kind, "id": id})
		}
	}
}

// annotate marks imports and links on models and keeps only the version images at the rating
// levels asked for, which never exceed what the account may see.
func (s *service) annotate(ctx context.Context, account store.Account, models []model, levels int) error {
	keys := []string{}
	for i := range models {
		m := &models[i]
		m.Source = modelURL(m.ID)
		keys = append(keys, refID(m.ID, 0))
		for j := range m.Versions {
			v := &m.Versions[j]
			keys = append(keys, refID(m.ID, v.ID))
			v.Images = slices.DeleteFunc(v.Images, func(image versionImage) bool {
				return levelBits(strings.Trim(string(image.NSFWLevel), `"`))&levels == 0
			})
		}
	}
	if s.Enabled("library") {
		imported, err := library.ImportedReferences(ctx, s.Store, keys, account.Access.Features["uncensoredModels"])
		if err != nil {
			return err
		}
		for i := range models {
			m := &models[i]
			m.Imported = imported[refID(m.ID, 0)]
			for j := range m.Versions {
				v := &m.Versions[j]
				v.Imported = imported[refID(m.ID, v.ID)]
			}
		}
	}
	if len(models) == 0 || s.Radiance == nil {
		return nil
	}
	ids := make([]int64, 0, len(models))
	for _, model := range models {
		ids = append(ids, model.ID)
	}
	lookup, err := json.Marshal(ids)
	if err != nil {
		return err
	}
	links := map[int64]string{}
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT model_id,radiance_model FROM civitai_model_links
			WHERE model_id IN (SELECT value FROM json_each(?))`, string(lookup))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id int64
			var model string
			if err := rows.Scan(&id, &model); err != nil {
				return err
			}
			links[id] = model
		}
		return rows.Err()
	})
	if err != nil || len(links) == 0 {
		return err
	}
	available, err := s.Radiance.Catalogue(ctx, s.Store, account)
	if err != nil {
		return nil
	}
	installed := map[string]bool{}
	for _, model := range available {
		installed[model.ID] = true
	}
	for i := range models {
		if linked := links[models[i].ID]; linked != "" {
			present := installed[linked]
			models[i].Installed = &present
		}
	}
	return nil
}

func (s *service) link(w http.ResponseWriter, r *http.Request, a store.Account) {
	if a.Role != store.Administrator || s.Radiance == nil {
		plugin.Problem(w, 403, "Administrator access required")
		return
	}
	var request struct {
		Model string `json:"model"`
	}
	if !plugin.Decode(w, r, &request) {
		return
	}
	m, ok := s.load(w, r, a)
	if !ok {
		return
	}
	ctx := r.Context()
	available, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		plugin.Problem(w, 502, "Could not load the Radiance catalogue")
		return
	}
	found := false
	for _, model := range available {
		if request.Model == model.ID {
			found = true
			break
		}
	}
	if !found {
		plugin.Problem(w, 404, "Choose an advertised Radiance model")
		return
	}
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO civitai_model_links VALUES (?,?)
			ON CONFLICT(model_id) DO UPDATE SET radiance_model=excluded.radiance_model`, m.ID, request.Model)
		return err
	})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	if recipients, err := s.Store.AccessRecipients(ctx, 0, "*"); err == nil {
		for _, account := range recipients {
			s.Publish(account, "model.linked", map[string]int64{"id": m.ID})
		}
	}
	plugin.JSON(w, 200, map[string]any{"id": m.ID, "model": request.Model})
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
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		plugin.Problem(w, 400, "Choose a Civitai version ID")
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
	if s.Enabled("library") {
		id := refID(v.ModelID, v.ID)
		imported, err := library.ImportedReferences(r.Context(), s.Store, []string{id}, a.Access.Features["uncensoredModels"])
		if err != nil {
			plugin.Internal(w, err)
			return
		}
		v.Imported = imported[id]
	}
	plugin.JSON(w, 200, v)
}

func (s *service) importVersion(w http.ResponseWriter, r *http.Request, a store.Account) {
	if a.Role != store.Administrator {
		plugin.Problem(w, 403, "Administrator access required")
		return
	}
	if !s.Enabled("library") {
		plugin.Problem(w, 409, "Enable the Library plugin to import references")
		return
	}
	v, ok := s.loadVersion(w, r, a)
	if !ok {
		return
	}
	name := v.Model.Name
	if name == "" {
		name = v.Name
	}
	m := model{ID: v.ModelID, Name: name, Type: v.Model.Type,
		NSFW: v.Model.NSFW == nil || *v.Model.NSFW, Versions: []modelVersion{v.modelVersion}}
	result, err := s.saveReference(r.Context(), m, v.ID)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	s.publishImport(r.Context(), result.Kind, result.ID)
	plugin.JSON(w, 201, result)
}
