// Package loras is Library's LoRAs: the job each does and which go together, who may use them, which are
// installed, how much each is used and whether Civitai has a newer version. It reads their records and what
// Radiance and studio-agent list, and turns one Studio manages on or off in Radiance. Bringing files in and
// filling in their records are for the parts after it.
package loras

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Service lists LoRAs, and turns on and off those Studio manages, for the people and models who ask.
type Service struct {
	*core.Service
	// adapterPaths are the files of the LoRAs Radiance doesn't list, by ID.
	adapterPaths map[string]string
	// installed is studio-agent's listing, kept briefly for the LoRA list.
	installed *keptListing
}

func New(c *core.Service, adapterPaths map[string]string) *Service {
	return &Service{Service: c, adapterPaths: adapterPaths, installed: &keptListing{}}
}

type loraQuery struct {
	ID    string `json:"-" query:"id"`
	Model string `json:"-" query:"model"`
}

// loraInfo is a LoRA's Library record, where it has one, and whether a model can use it now.
type loraInfo struct {
	ID        string         `json:"id"`
	Catalogue *records.Entry `json:"catalogue"`
	Available bool           `json:"available"`
	Managed   bool           `json:"managed"`
}

// Info reads a LoRA's record and whether a model can use it now.
func (s *Service) Info(ctx context.Context, a accounts.Account, in loraQuery) (loraInfo, error) {
	if in.ID == "" || len(in.ID) > 256 {
		return loraInfo{}, plugin.ToolError{Message: "Choose an adapter"}
	}
	if err := s.canUseLoras(ctx, a, in.Model); err != nil {
		return loraInfo{}, err
	}
	out := loraInfo{ID: in.ID}
	record, err := records.Get(ctx, s.Store, 0, "loras", in.ID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return loraInfo{}, err
	}
	if err == nil {
		if record.Uncensored && !a.Access.Features["uncensoredModels"] {
			return loraInfo{}, plugin.Missing(sql.ErrNoRows, records.NotFound)
		}
		out.Catalogue = &record
	}
	names, err := s.Radiance.LoRANames(ctx, in.Model)
	if err != nil {
		return loraInfo{}, loraUpstream(err)
	}
	out.Available = slices.Contains(names, in.ID)
	_, out.Managed = s.adapterPaths[in.ID]
	return out, nil
}

type adapterForm struct {
	ID string `json:"id"`
}

// LoadAdapter turns on a LoRA Studio manages, and UnloadAdapter turns one off.
func (s *Service) LoadAdapter(ctx context.Context, a accounts.Account, in adapterForm) (radiance.AdapterAction, error) {
	return s.SetAdapter(ctx, a, in.ID, true)
}

func (s *Service) UnloadAdapter(ctx context.Context, a accounts.Account, in adapterForm) (radiance.AdapterAction, error) {
	return s.SetAdapter(ctx, a, in.ID, false)
}

// SetAdapter turns a LoRA Studio manages on or off in Radiance and tells everyone.
func (s *Service) SetAdapter(ctx context.Context, a accounts.Account, id string, load bool) (radiance.AdapterAction, error) {
	if a.Role != accounts.Administrator || !a.Access.Features["loras"] {
		return radiance.AdapterAction{}, accounts.ErrForbidden
	}
	path, ok := s.adapterPaths[id]
	if !ok {
		return radiance.AdapterAction{}, plugin.Refuse(http.StatusNotFound, "This adapter is not managed by Studio")
	}
	result, err := s.Radiance.SetAdapter(ctx, id, path, load)
	if err != nil {
		return result, plugin.UpstreamError(err)
	}
	if accounts, err := s.Store.Accounts.AccessRecipients(ctx, 0, "*"); err == nil {
		for _, id := range accounts {
			adapterChanged.Publish(s.Publish, id, result)
		}
	}
	return result, nil
}

var adapterChanged = events.Of[radiance.AdapterAction]("library.adapter.changed")

type modelQuery struct {
	Model string `json:"-" query:"model"`
}

// loraCards are Radiance's cards for a model's LoRAs, as it lists them.
type loraCards struct {
	Object string                       `json:"object"`
	Data   []map[string]json.RawMessage `json:"data"`
}

// List is what Radiance lists for a model, without what the account may not see.
func (s *Service) List(ctx context.Context, a accounts.Account, in modelQuery) (loraCards, error) {
	if err := s.canUseLoras(ctx, a, in.Model); err != nil {
		return loraCards{}, err
	}
	result, err := s.Radiance.LoRAs(ctx, in.Model)
	if err != nil {
		return loraCards{}, loraUpstream(err)
	}
	var list loraCards
	if err := json.Unmarshal(result, &list); err != nil {
		return loraCards{}, err
	}
	restricted, err := Restricted(ctx, s.Store, a)
	if err != nil {
		return loraCards{}, plugin.Missing(err, records.NotFound)
	}
	list.Data = slices.DeleteFunc(list.Data, func(d map[string]json.RawMessage) bool {
		var id string
		_ = json.Unmarshal(d["id"], &id)
		return restricted[id]
	})
	return list, nil
}

func loraUpstream(err error) error {
	if upstream, ok := errors.AsType[*radiance.HTTPError](err); ok && upstream.Status == http.StatusConflict {
		return plugin.Refuse(http.StatusConflict, "LoRAs are not available for this model right now")
	}
	return plugin.UpstreamError(err)
}

func (s *Service) canUseLoras(ctx context.Context, a accounts.Account, model string) error {
	if !a.Access.Features["loras"] {
		return accounts.FeatureError("loras")
	}
	if model == "" {
		return plugin.ToolError{Message: "Choose a model"}
	}
	return plugin.Missing(s.Store.Accounts.CheckModel(ctx, a, model), records.NotFound)
}
