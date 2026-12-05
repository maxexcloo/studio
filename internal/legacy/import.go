// Package legacy imports a stopped Studio installation or a consistent snapshot.
package legacy

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store"
)

type Stats struct {
	Accounts, Groups, Media, Skipped, Verdicts, Views, Lineage, History int
	Library, GalleryRows, Unfinished                                    int
	Info, Mismatches                                                    map[string]int
}

func (s Stats) Report(w io.Writer, dry bool) {
	label := "Import"
	if dry {
		label = "Dry run"
	}
	fmt.Fprintf(w, "%s: %d accounts, %d groups, %d media, %d skipped, %d verdicts, %d saved views, %d lineage links, %d history records\n",
		label, s.Accounts, s.Groups, s.Media, s.Skipped, s.Verdicts, s.Views, s.Lineage, s.History)
	if s.Library > 0 {
		fmt.Fprintf(w, "Library: %d records\n", s.Library)
	}
	fmt.Fprintf(w, "Gallery rows: %d (%d unfinished)\nMismatches: %d\n", s.GalleryRows, s.Unfinished, s.MismatchCount())
	reportCounts(w, s.Mismatches)
	if len(s.Info) > 0 {
		fmt.Fprintln(w, "Info:")
		reportCounts(w, s.Info)
	}
}

func reportCounts(w io.Writer, counts map[string]int) {
	for _, reason := range slices.Sorted(maps.Keys(counts)) {
		fmt.Fprintf(w, "- %s: %d\n", reason, counts[reason])
	}
}

func (s Stats) MismatchCount() int {
	var count int
	for _, n := range s.Mismatches {
		count += n
	}
	return count
}

type itemRef struct{ owner, item string }
type lineage struct {
	child, parent itemRef
	parentJob     string
}

type importer struct {
	source      *source
	dry         bool
	db          *store.Store
	files       *media.Files
	progress    io.Writer
	stats       Stats
	owners      map[string]int64
	items, jobs map[itemRef]int64
	keys        map[itemRef]int64
	lineage     []lineage
	history     []rawRecord
}

func Run(ctx context.Context, from, to string, dry bool, progress io.Writer) (Stats, error) {
	src, err := openSource(ctx, from, "")
	if err != nil {
		return Stats{}, err
	}
	defer src.close()
	accounts, err := src.accounts(ctx)
	if err != nil {
		return Stats{}, fmt.Errorf("read legacy accounts: %w", err)
	}
	i := importer{source: src, dry: dry, progress: progress, owners: map[string]int64{}, items: map[itemRef]int64{}, jobs: map[itemRef]int64{}, keys: map[itemRef]int64{}}
	var local bool
	err = src.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM studio_gallery
		WHERE CASE WHEN json_valid(value) THEN coalesce(json_extract(value,'$.ownerId'),'')='' ELSE 0 END) OR
		EXISTS(SELECT 1 FROM studio_documents WHERE name IN ('preferences:','dream:','taste:','characters:'))`).Scan(&local)
	if err != nil {
		return i.stats, fmt.Errorf("read legacy gallery schema: %w", err)
	}
	hasPresets, err := src.hasTable(ctx, "studio_user_presets")
	if err != nil {
		return i.stats, err
	}
	if hasPresets && !local {
		if err := src.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM studio_user_presets WHERE owner_id='')").Scan(&local); err != nil {
			return i.stats, err
		}
	}
	i.stats.Accounts = len(accounts.Accounts)
	i.stats.Groups = len(accounts.Profiles)
	if local {
		i.stats.Accounts++
		i.owners[""] = 0
	}
	for _, a := range accounts.Accounts {
		if a.ID == "" {
			i.mismatch("account missing its legacy ID")
			continue
		}
		if _, exists := i.owners[a.ID]; exists {
			i.mismatch("duplicate legacy account ID")
		}
		if a.OIDC.Subject == "" || a.OIDC.Issuer == "" {
			i.note("account requires OIDC linking")
		}
		if _, ok := accounts.Profiles[a.AccessProfileID]; !ok && a.Role != store.Administrator {
			i.note("account has no matching group")
		}
		i.owners[a.ID] = 0
	}
	if !dry {
		if err := differentTarget(src, to); err != nil {
			return i.stats, err
		}
		db, err := store.Open(ctx, filepath.Join(to, "studio.sqlite"))
		if err != nil {
			return i.stats, err
		}
		defer db.Close()
		i.db = db
		i.files, err = media.New(filepath.Join(to, "studio"), db, events.New())
		if err != nil {
			return i.stats, err
		}
		i.owners, err = importAccounts(ctx, db, accounts, local)
		if err != nil {
			return i.stats, err
		}
	}
	fmt.Fprintf(progress, "Read %d legacy accounts and %d groups\n", i.stats.Accounts, i.stats.Groups)
	if err := i.gallery(ctx); err != nil {
		return i.stats, fmt.Errorf("read legacy gallery: %w", err)
	}
	if err := i.documents(ctx); err != nil {
		return i.stats, fmt.Errorf("read legacy documents: %w", err)
	}
	if err := i.finish(ctx); err != nil {
		return i.stats, err
	}
	err = i.library(ctx, hasPresets)
	return i.stats, err
}

func differentTarget(src *source, to string) error {
	if err := os.MkdirAll(to, 0o700); err != nil {
		return err
	}
	legacy, err := src.root.Stat("studio.sqlite")
	if err != nil {
		return err
	}
	dest, err := os.Stat(filepath.Join(to, "studio.sqlite"))
	if err == nil && os.SameFile(legacy, dest) {
		return errors.New("legacy and Studio Next database must be different files")
	}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func (i *importer) gallery(ctx context.Context) error {
	rows, err := i.source.db.QueryContext(ctx, "SELECT key,value FROM studio_gallery ORDER BY key")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var key, value string
		if err := rows.Scan(&key, &value); err != nil {
			return err
		}
		i.stats.GalleryRows++
		var item legacyItem
		if err := json.Unmarshal([]byte(value), &item); err != nil {
			i.skip("invalid gallery record")
			continue
		}
		if err := i.addItem(ctx, key, item); err != nil {
			return err
		}
	}
	return rows.Err()
}

func (i *importer) addItem(ctx context.Context, key string, item legacyItem) error {
	owner, known := i.owners[item.OwnerID]
	if len(item.Dream) > 0 && string(item.Dream) != "null" {
		i.stats.History++
		if !i.dry {
			var id *int64
			if known {
				id = &owner
			}
			i.history = append(i.history, rawRecord{"gallery:" + key, "dream-item", id, string(item.Dream)})
		}
	}
	if item.Status != "done" {
		i.stats.Skipped++
		i.stats.Unfinished++
		return nil
	}
	if !known {
		i.skip("media owner missing from accounts")
		return nil
	}
	if item.Type != "image" && item.Type != "video" {
		i.skip("unsupported gallery media kind")
		return nil
	}
	file, err := i.source.media(item.URL)
	switch {
	case errors.Is(err, os.ErrNotExist):
		i.skip("media file missing")
		return nil
	case errors.Is(err, os.ErrPermission):
		i.skip("media file inaccessible")
		return nil
	case errors.Is(err, os.ErrInvalid):
		i.skip("invalid media reference or file")
		return nil
	case err != nil:
		return err
	}
	defer file.Close()
	ref := itemRef{item.OwnerID, first(item.ID, key)}
	if _, exists := i.items[ref]; exists {
		i.mismatch("duplicate legacy media ID")
	}
	job := itemRef{item.OwnerID, item.JobID}
	n := int64(i.stats.Media + 1)
	mime := mediaMIME(item.Type, file.Name())
	if mime == "" {
		i.skip("unsupported media file extension")
		return nil
	}
	record := item.record(owner, mime)
	if !i.dry {
		n, err = i.files.Import(ctx, key, item.ID, media.Input{Record: record, Body: file})
		if err != nil {
			return fmt.Errorf("copy and thumbnail legacy media record %d: %w", i.stats.Media+1, err)
		}
	}
	i.items[ref] = n
	i.keys[itemRef{item.OwnerID, key}] = n
	if job.item != "" && i.jobs[job] == 0 {
		i.jobs[job] = n
	}
	i.stats.Media++
	if record.Verdict != "neutral" {
		i.stats.Verdicts++
	}
	if item.ParentItemID != "" || item.ParentJobID != "" {
		i.lineage = append(i.lineage, lineage{ref, itemRef{item.OwnerID, item.ParentItemID}, item.ParentJobID})
	}
	if i.stats.Media%100 == 0 {
		fmt.Fprintf(i.progress, "Processed %d media (%d skipped)\n", i.stats.Media, i.stats.Skipped)
	}
	return nil
}

func (item legacyItem) record(owner int64, mime string) store.Media {
	verdict := "neutral"
	if item.Rating == "liked" {
		verdict = "like"
	}
	if item.Rating == "disliked" {
		verdict = "dislike"
	}
	params := map[string]json.RawMessage{}
	_ = json.Unmarshal(item.Settings, &params)
	if params == nil {
		params = map[string]json.RawMessage{}
	}
	if item.Negative != "" {
		params["negativePrompt"], _ = json.Marshal(item.Negative)
	}
	if item.OriginalPrompt != "" {
		params["originalPrompt"], _ = json.Marshal(item.OriginalPrompt)
	}
	raw, _ := json.Marshal(params)
	var at int64
	if parsed, err := time.Parse(time.RFC3339, first(item.CreatedAt, item.GalleryAt)); err == nil {
		at = parsed.UnixMilli()
	}
	set := ""
	if item.ResultSet.ID != "" {
		set = "legacy:set:" + item.ResultSet.ID
	} else if item.JobID != "" {
		set = "legacy:job:" + item.JobID
	}
	duration := item.DurationMS
	if item.PlaybackDurationMS > 0 {
		duration = item.PlaybackDurationMS
	}
	source := "generation"
	if item.Uploaded {
		source = "upload"
		if item.Source.URL != "" {
			source = "import"
		}
	}
	return store.Media{AccountID: owner, Kind: item.Type, Source: source, Width: item.Width, Height: item.Height, Duration: duration / 1000, MIME: mime,
		Prompt: item.Prompt, Model: item.Model, Params: raw, SetID: set, CreatedAt: at, Verdict: verdict,
		Title: first(item.ResultMetadata.Title, item.Title, item.ResultSet.Title), Notes: first(item.ResultMetadata.Notes, item.Notes, item.ResultSet.Context.Notes, item.ResultSet.Caption)}
}

func (i *importer) mismatch(reason string) {
	if i.stats.Mismatches == nil {
		i.stats.Mismatches = make(map[string]int)
	}
	i.stats.Mismatches[reason]++
}

func (i *importer) note(reason string) {
	if i.stats.Info == nil {
		i.stats.Info = make(map[string]int)
	}
	i.stats.Info[reason]++
}

func (i *importer) skip(reason string) {
	i.stats.Skipped++
	i.mismatch(reason)
}

func first(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}

func (i *importer) finish(ctx context.Context) error {
	parents := map[int64]int64{}
	for _, link := range i.lineage {
		child, parent := i.items[link.child], i.items[link.parent]
		if parent == 0 && link.parentJob != "" {
			parent = i.jobs[itemRef{link.child.owner, link.parentJob}]
		}
		if child != 0 && parent != 0 && child != parent {
			parents[child] = parent
		} else {
			i.mismatch("unresolved media lineage")
		}
	}
	i.stats.Lineage = len(parents)
	if i.dry {
		return nil
	}
	return i.db.Write(ctx, func(tx *sql.Tx) error {
		for _, child := range i.items {
			var parent *int64
			if id, ok := parents[child]; ok {
				parent = &id
			}
			if _, err := tx.ExecContext(ctx, "UPDATE media SET parent_id=? WHERE id=?", parent, child); err != nil {
				return err
			}
		}
		for _, r := range i.history {
			if _, err := tx.ExecContext(ctx, `INSERT INTO legacy_import_records VALUES (?,?,?,?)
				ON CONFLICT(source_key) DO UPDATE SET account_id=excluded.account_id,kind=excluded.kind,value=excluded.value`,
				r.key, r.owner, r.kind, r.value); err != nil {
				return err
			}
		}
		return nil
	})
}

func (i *importer) importPreferences(ctx context.Context, id int64, off map[string]bool) error {
	data, err := json.Marshal(off)
	if err != nil {
		return err
	}
	return i.db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE accounts SET feature_off=? WHERE id=?", string(data), id)
		return err
	})
}

var legacyMIME = map[string]string{
	".avif": "image/avif", ".bmp": "image/bmp", ".gif": "image/gif", ".jpeg": "image/jpeg", ".jpg": "image/jpeg",
	".png": "image/png", ".tif": "image/tiff", ".tiff": "image/tiff", ".webp": "image/webp",
	".m4v": "video/mp4", ".mkv": "video/x-matroska", ".mov": "video/quicktime", ".mp4": "video/mp4", ".webm": "video/webm",
}

func mediaMIME(kind, filename string) string {
	value := legacyMIME[strings.ToLower(filepath.Ext(filename))]
	if strings.HasPrefix(value, kind+"/") {
		return value
	}
	return ""
}
