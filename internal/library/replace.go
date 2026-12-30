package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/names"
	"github.com/maxexcloo/studio/internal/library/records"
)

// replaceLora finishes a LoRA's update once its file lands: the record of the version it
// replaces moves to the new file, keeping the old name as an alias so what was made with it and
// what names it follow, and the old file goes unless work still to run names it.
func (l library) replaceLora(ctx context.Context, file string) error {
	listing, err := l.Agent.List(ctx)
	if err != nil {
		return err
	}
	var landed struct {
		Civitai struct {
			ID int64 `json:"id"`
		} `json:"civitai"`
		Studio struct {
			Replaces string `json:"replaces"`
		} `json:"studio"`
	}
	var src *records.Source
	for _, f := range listing.Files {
		if f.Directory == "loras" && f.Name == file {
			_ = json.Unmarshal(f.Metadata, &landed)
			src = records.SourceOf(f.Metadata)
		}
	}
	from, to := landed.Studio.Replaces, strings.TrimSuffix(file, ".safetensors")
	if from == "" || from == to {
		return nil
	}
	queued := false
	err = l.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM jobs, json_each(jobs.loras) j
			WHERE NOT (`+names.Finished+`) AND (j.value=?1 OR substr(j.value, 1, length(?1)+1)=?1||':'))`, from).Scan(&queued)
	})
	if err != nil {
		return err
	}
	if err := l.moveLora(ctx, from, to, landed.Civitai.ID, src); err != nil {
		return err
	}
	if queued {
		return nil
	}
	if err := l.dropFile(ctx, folderFile{Directory: "loras", Name: from + ".safetensors"}); err != nil {
		if missing, ok := errors.AsType[*agent.Error](err); !ok || missing.Status != 404 {
			return err
		}
	}
	return nil
}

// moveLora moves a LoRA's record to the file that took its place, keeping the old name as an alias
// so what was made with it and what names it follow. version is the new file's Civitai version,
// 0 for the same file under another name; src refreshes Civitai source metadata when updating.
func (l library) moveLora(ctx context.Context, from, to string, version int64, src *records.Source) error {
	var old, saved records.Entry
	recorded := true
	err := l.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		old, err = records.Scan(tx.QueryRowContext(ctx, "SELECT "+records.Fields+" FROM library_items WHERE owner_id=0 AND kind='loras' AND id=?", from))
		if recorded = !errors.Is(err, sql.ErrNoRows); !recorded {
			return nil
		}
		if err != nil {
			return err
		}
		var data map[string]json.RawMessage
		if err := json.Unmarshal(old.Data, &data); err != nil {
			return err
		}
		var aliases []string
		_ = json.Unmarshal(data["aliases"], &aliases)
		aliases = append(aliases, from)
		slices.Sort(aliases)
		data["aliases"], _ = json.Marshal(slices.Compact(aliases))
		if version != 0 {
			data["versionId"], _ = json.Marshal(version)
		}
		if src != nil {
			if src.ModelID > 0 {
				data["modelId"], _ = json.Marshal(src.ModelID)
			}
			if src.URL != "" {
				data["source"], _ = json.Marshal(src.URL)
			}
			if len(src.TriggerWords) > 0 {
				var existing []string
				_ = json.Unmarshal(data["triggers"], &existing)
				var filled map[string]struct{ Value []string }
				_ = json.Unmarshal(data["filled"], &filled)
				// Refresh triggers unless a person customised them since Studio filled them.
				if len(existing) == 0 || slices.Equal(existing, filled["triggers"].Value) {
					data["triggers"], _ = json.Marshal(src.TriggerWords)
				}
			}
		}
		next := old
		next.ID, next.Version = to, 0
		if next.Data, err = json.Marshal(data); err != nil {
			return err
		}
		if saved, err = records.Save(ctx, tx, next, 0); err != nil {
			return err
		}
		// A new version of a reviewed LoRA stays reviewed, so nothing using it disappears, but Changed.
		if _, err := tx.ExecContext(ctx, `UPDATE library_items SET (reviewed_at,reviewed_by,reviewed_version)=(SELECT reviewed_at,reviewed_by,0
			FROM library_items WHERE owner_id=0 AND kind='loras' AND id=?) WHERE owner_id=0 AND kind='loras' AND id=?`, from, to); err != nil {
			return err
		}
		if saved, err = records.Reread(ctx, tx, saved); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM library_items WHERE owner_id=0 AND kind='loras' AND id=?", from); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "DELETE FROM library_lora_updates WHERE id=?", from)
		return err
	})
	if err == nil && recorded {
		l.Changed(ctx, core.ItemSaved, saved)
		l.Changed(ctx, core.ItemDeleted, old)
		l.applyBase(ctx, saved)
	}
	return err
}
