package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

type loraQuery struct {
	ID    string `json:"-" query:"id"`
	Model string `json:"-" query:"model"`
}

// loraInfo is a LoRA's Library record, where it has one, and whether a model can use it now.
type loraInfo struct {
	ID        string `json:"id"`
	Catalogue *Entry `json:"catalogue"`
	Available bool   `json:"available"`
	Managed   bool   `json:"managed"`
}

func (l library) adapterInfo(ctx context.Context, a accounts.Account, in loraQuery) (loraInfo, error) {
	if in.ID == "" || len(in.ID) > 256 {
		return loraInfo{}, plugin.ToolError{Message: "Choose an adapter"}
	}
	if err := l.canUseLoras(ctx, a, in.Model); err != nil {
		return loraInfo{}, err
	}
	out := loraInfo{ID: in.ID}
	record, err := get(ctx, l.Store, 0, "loras", in.ID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return loraInfo{}, err
	}
	if err == nil {
		if record.Uncensored && !a.Access.Features["uncensoredModels"] {
			return loraInfo{}, plugin.Missing(sql.ErrNoRows, notFound)
		}
		out.Catalogue = &record
	}
	names, err := l.Radiance.LoRANames(ctx, in.Model)
	if err != nil {
		return loraInfo{}, loraUpstream(err)
	}
	out.Available = slices.Contains(names, in.ID)
	_, out.Managed = l.adapterPaths[in.ID]
	return out, nil
}

type adapterForm struct {
	ID string `json:"id"`
}

func (l library) loadAdapter(ctx context.Context, a accounts.Account, in adapterForm) (radiance.AdapterAction, error) {
	return l.setAdapter(ctx, a, in.ID, true)
}

func (l library) unloadAdapter(ctx context.Context, a accounts.Account, in adapterForm) (radiance.AdapterAction, error) {
	return l.setAdapter(ctx, a, in.ID, false)
}

func (l library) setAdapter(ctx context.Context, a accounts.Account, id string, load bool) (radiance.AdapterAction, error) {
	if a.Role != accounts.Administrator || !a.Access.Features["loras"] {
		return radiance.AdapterAction{}, accounts.ErrForbidden
	}
	path, ok := l.adapterPaths[id]
	if !ok {
		return radiance.AdapterAction{}, plugin.Refuse(http.StatusNotFound, "This adapter is not managed by Studio")
	}
	result, err := l.Radiance.SetAdapter(ctx, id, path, load)
	if err != nil {
		return result, plugin.UpstreamError(err)
	}
	if accounts, err := l.Store.Accounts.AccessRecipients(ctx, 0, "*"); err == nil {
		for _, id := range accounts {
			adapterChanged.Publish(l.Publish, id, result)
		}
	}
	return result, nil
}

// recordedLoras are the IDs of every LoRA record, whoever may see it.
func recordedLoras(ctx context.Context, tx *sql.Tx) ([]string, error) {
	rows, err := tx.QueryContext(ctx, "SELECT id FROM library_items WHERE owner_id=0 AND kind='loras'")
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (id string, err error) { return id, rows.Scan(&id) })
}

// withInstalled marks which LoRA records have their file in Radiance's lora-dir and adds the
// files without a record yet as unsaved entries (version 0), keeping the page in ID order. recorded
// are the LoRAs with a record as of the read that found items: one recorded since is in neither, so it
// lists as its file rather than going missing.
func (l library) withInstalled(ctx context.Context, a accounts.Account, items []Entry, recorded []string, query, after string) ([]Entry, error) {
	if l.Agent == nil {
		return items, nil
	}
	listing, err := l.installedFiles(ctx)
	if err != nil {
		slog.Warn("Studio could not list the installed LoRAs", "error", err)
		return items, nil
	}
	installed := map[string]bool{}
	sources := map[string]*Source{}
	for _, file := range listing.Files {
		if file.Directory == "loras" {
			id := strings.TrimSuffix(file.Name, ".safetensors")
			installed[id], sources[id] = true, sourceOf(file.Metadata)
		}
	}
	for n := range items {
		found := installed[items[n].ID]
		items[n].Installed, items[n].Source = &found, sources[items[n].ID]
	}
	// A file whose record the page leaves out (another page, the search, uncensored) stays out.
	for _, id := range recorded {
		delete(installed, id)
	}
	for id := range installed {
		uncensored := sources[id] != nil && sources[id].Uncensored
		if uncensored && !a.Access.Features["uncensoredModels"] {
			continue
		}
		name := radiance.ModelName(id)
		if id > after && (query == "" || strings.Contains(strings.ToLower(name+" "+id), strings.ToLower(query))) {
			items = append(items, Entry{Kind: "loras", ID: id, Name: name, Data: json.RawMessage("{}"), Uncensored: uncensored, Installed: new(true), Source: sources[id]})
		}
	}
	slices.SortFunc(items, func(a, b Entry) int { return strings.Compare(a.ID, b.ID) })
	return items, nil
}

// LatestVersion is the newest Civitai version of a LoRA's model, as the last update check found it.
type LatestVersion struct {
	VersionID int64  `json:"versionId"`
	Name      string `json:"name"`
	CheckedAt int64  `json:"checkedAt"`
}

// CivitaiLora is a LoRA record imported from Civitai, with the version its file came from.
type CivitaiLora struct {
	ID                 string
	ModelID, VersionID int64
}

// CivitaiLoras lists the LoRA records that name a Civitai model and version.
func CivitaiLoras(ctx context.Context, db *store.Store) ([]CivitaiLora, error) {
	var loras []CivitaiLora
	err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,model_id,version_id FROM library_items
			WHERE owner_id=0 AND kind='loras' AND model_id>0 AND version_id>0 ORDER BY id`)
		if err != nil {
			return err
		}
		loras, err = database.Collect(rows, func(rows *sql.Rows) (CivitaiLora, error) {
			var lora CivitaiLora
			err := rows.Scan(&lora.ID, &lora.ModelID, &lora.VersionID)
			return lora, err
		})
		return err
	})
	return loras, err
}

// RecordLatest keeps what an update check found for a LoRA record.
func RecordLatest(ctx context.Context, db *store.Store, id string, latest LatestVersion) error {
	return db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO library_lora_updates VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE
			SET version_id=excluded.version_id,name=excluded.name,checked_at=excluded.checked_at`,
			id, latest.VersionID, latest.Name, latest.CheckedAt)
		return err
	})
}

// withLatest adds the last update check's findings to Civitai LoRA records, marking those whose
// version is older than Civitai's newest.
func (l library) withLatest(ctx context.Context, items []Entry) error {
	latest := map[string]LatestVersion{}
	outdated := map[string]bool{}
	err := l.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT u.id,u.version_id,u.name,u.checked_at,u.version_id<>i.version_id
			FROM library_lora_updates u JOIN library_items i ON i.owner_id=0 AND i.kind='loras' AND i.id=u.id`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			var v LatestVersion
			var newer bool
			if err := rows.Scan(&id, &v.VersionID, &v.Name, &v.CheckedAt, &newer); err != nil {
				return err
			}
			latest[id], outdated[id] = v, newer
		}
		return rows.Err()
	})
	for n := range items {
		if v, ok := latest[items[n].ID]; ok {
			items[n].Latest, items[n].Outdated = &v, outdated[items[n].ID]
		}
	}
	return err
}
