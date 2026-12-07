// Package legacy imports, and until cutover syncs, a legacy Studio data directory, which it only reads.
package legacy

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugins/library"
	"github.com/maxexcloo/studio/internal/store"
)

type Stats struct {
	Accounts    int            `json:"accounts"`
	Groups      int            `json:"groups"`
	Media       int            `json:"media"`
	Skipped     int            `json:"skipped"`
	Verdicts    int            `json:"verdicts"`
	Views       int            `json:"views"`
	Shares      int            `json:"shares"`
	Lineage     int            `json:"lineage"`
	History     int            `json:"history"`
	Library     int            `json:"library"`
	GalleryRows int            `json:"galleryRows"`
	Unfinished  int            `json:"unfinished"`
	Removed     int            `json:"removed"`
	Info        map[string]int `json:"info,omitempty"`
	Mismatches  map[string]int `json:"mismatches,omitempty"`
	// MismatchKeys names the legacy records of each mismatch, up to maxKeys per reason.
	MismatchKeys map[string][]string `json:"mismatchKeys,omitempty"`
}

// maxKeys bounds the legacy keys Stats lists for each mismatch reason.
const maxKeys = 50

func (s Stats) Report(w io.Writer, dry bool) {
	label := "Import"
	if dry {
		label = "Dry run"
	}
	fmt.Fprintf(w, "%s: %d accounts, %d groups, %d media, %d skipped, %d verdicts, %d saved views, %d share links, %d lineage links, %d history records\n",
		label, s.Accounts, s.Groups, s.Media, s.Skipped, s.Verdicts, s.Views, s.Shares, s.Lineage, s.History)
	if s.Library > 0 {
		fmt.Fprintf(w, "Library: %d records\n", s.Library)
	}
	if s.Removed > 0 {
		fmt.Fprintf(w, "Removed: %d records no longer in legacy\n", s.Removed)
	}
	fmt.Fprintf(w, "Gallery rows: %d (%d unfinished)\nMismatches: %d\n", s.GalleryRows, s.Unfinished, s.MismatchCount())
	reportCounts(w, s.Mismatches, s.MismatchKeys)
	if len(s.Info) > 0 {
		fmt.Fprintln(w, "Info:")
		reportCounts(w, s.Info, nil)
	}
}

func reportCounts(w io.Writer, counts map[string]int, keys map[string][]string) {
	for _, reason := range slices.Sorted(maps.Keys(counts)) {
		fmt.Fprintf(w, "- %s: %d", reason, counts[reason])
		if len(keys[reason]) > 0 {
			fmt.Fprintf(w, " (%s)", strings.Join(keys[reason], ", "))
		}
		fmt.Fprintln(w)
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
	dry, copy   bool
	db          *store.Store
	files       *media.Files
	progress    io.Writer
	stats       Stats
	owners      map[string]int64
	items, jobs map[itemRef]int64
	outputs     map[outputRef]int64
	// deleted holds item and job references whose media Studio deleted, so lineage to them is expected.
	deleted map[itemRef]bool
	// finished holds the item and job references of legacy's finished images and videos, which
	// Studio should hold.
	finished map[itemRef]bool
	keys     map[itemRef]int64
	known    map[string]store.LegacyMedia
	// models maps legacy profile IDs to the Radiance models they ran, and profiles holds each
	// profile, as it is or as legacy last kept it.
	models   map[string]string
	profiles map[string]library.Entry
	// ran holds, by each model value gallery rows name, the kind, profile and recorded profile name
	// of its rows, to name values without a Library record.
	ran map[string]ranModel
	// hashes holds what Studio last applied of each other legacy row, and hashed what this pass applies.
	hashes, hashed map[hashKey]string
	// unknown lists Library kinds and ID prefixes whose legacy source is missing.
	unknown [][2]string
	// failed holds the rows whose thumbnail failed in earlier passes, by key and hash, and
	// failures those failing in this one.
	failed, failures map[string]string
	seen             []string
	views            [][2]any
	// sets holds each legacy result set's first non-empty title, keyed by account and Studio set ID.
	sets map[setRef]string
	// links holds the IDs of the shares legacy result links map to.
	links []string
	// compared holds the IDs of legacy's comparisons.
	compared []string
	lineage  []lineage
	history  []rawRecord
	// versions holds the versions legacy kept of Library records, oldest first, by record key.
	versions map[string][]legacyVersion
	pending  []pendingItem
	upscales []upscale
	// remapped holds the rows waiting for fields a newer mapping adds.
	remapped []pendingItem
	// synced holds the media each account's batch created or changed.
	synced map[int64][]int64
	// thumbnailTime and writeTime add up the gallery's thumbnails and media writes.
	thumbnailTime, writeTime time.Duration
	// rows counts the legacy gallery, and written the media this pass recorded rather than kept.
	rows, written int
}

type setRef struct {
	owner int64
	id    string
}

// pendingItem is a gallery row waiting for its thumbnail before Studio records it.
type pendingItem struct {
	ref       store.LegacyRef
	item      legacyItem
	name      string
	record    store.Media
	thumbnail error
	// upscaleOf is the gallery key of the row whose upscale this is.
	upscaleOf string
}

// upscale links an imported upscale to its original, by their media.
type upscale struct {
	original itemRef
	id       int64
}

// Run imports a stopped legacy installation or a snapshot into the Studio data directory
// to, copying its media into Studio's storage. With dry, it only reads and reports, and
// snapshots the database under TMPDIR.
func Run(ctx context.Context, from, to string, dry bool, progress io.Writer) (Stats, error) {
	if dry {
		return run(ctx, options{from: from, scratch: os.TempDir(), progress: progress})
	}
	if err := differentTarget(from, to); err != nil {
		return Stats{}, err
	}
	scratch, err := snapshotDir(to)
	if err != nil {
		return Stats{}, err
	}
	db, err := store.Open(ctx, filepath.Join(to, database))
	if err != nil {
		return Stats{}, err
	}
	defer db.Close()
	files, err := media.New(filepath.Join(to, "studio"), db, events.New())
	if err != nil {
		return Stats{}, err
	}
	return run(ctx, options{from: from, scratch: scratch, db: db, files: files, copy: true, progress: progress})
}

type options struct {
	from, scratch string
	db            *store.Store
	files         *media.Files
	copy          bool
	progress      io.Writer
	// failed carries thumbnail failures from pass to pass, so an unchanged row is not retried.
	failed map[string]string
}

func run(ctx context.Context, o options) (_ Stats, err error) {
	start := time.Now()
	src, err := openSource(ctx, o.from, o.scratch)
	if err != nil {
		return Stats{}, err
	}
	defer src.close()
	snapshot := time.Since(start)
	fmt.Fprintf(o.progress, "Copied the legacy database in %s\n", snapshot.Round(time.Millisecond))
	accounts, err := src.accounts(ctx)
	if err != nil {
		return Stats{}, fmt.Errorf("read legacy accounts: %w", err)
	}
	i := importer{source: src, dry: o.db == nil, copy: o.copy, db: o.db, files: o.files, progress: o.progress,
		owners: map[string]int64{}, items: map[itemRef]int64{}, jobs: map[itemRef]int64{}, outputs: map[outputRef]int64{},
		keys: map[itemRef]int64{}, finished: map[itemRef]bool{}, models: map[string]string{}, profiles: map[string]library.Entry{}, ran: map[string]ranModel{}, seen: []string{}, views: [][2]any{}, sets: map[setRef]string{}, links: []string{}, compared: []string{},
		failed: o.failed, failures: map[string]string{}, synced: map[int64][]int64{}}
	if o.failed != nil {
		defer func() {
			if err == nil {
				clear(o.failed)
			}
			maps.Copy(o.failed, i.failures)
		}()
	}
	// Ownerless gallery rows also make a legacy Studio single-user; the gallery scan finds them.
	var local bool
	err = src.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM studio_documents
		WHERE name IN ('preferences:','dream:','taste:','characters:'))`).Scan(&local)
	if err != nil {
		return i.stats, fmt.Errorf("read legacy documents: %w", err)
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
	for _, a := range accounts.Accounts {
		if a.ID == "" {
			i.mismatch("account missing its legacy ID", "")
			continue
		}
		if _, exists := i.owners[a.ID]; exists {
			i.mismatch("duplicate legacy account ID", a.ID)
		}
		if a.OIDC.Subject == "" || a.OIDC.Issuer == "" {
			i.note("account requires OIDC linking")
		}
		if _, ok := accounts.Profiles[a.AccessProfileID]; !ok && a.Role != store.Administrator {
			i.note("account has no matching group")
		}
		i.owners[a.ID] = 0
	}
	if !i.dry {
		if err := i.loadHashes(ctx); err != nil {
			return i.stats, err
		}
		var gone int
		i.owners, gone, err = i.importAccounts(ctx, accounts)
		if err != nil {
			return i.stats, err
		}
		for range gone {
			i.note("account no longer in legacy")
		}
		if i.known, err = i.db.LegacyMedia(ctx); err != nil {
			return i.stats, err
		}
	}
	if local {
		if err := i.addLocal(ctx); err != nil {
			return i.stats, err
		}
	}
	scan := time.Now()
	fmt.Fprintf(i.progress, "Read %d legacy accounts, %d groups and %d Studio media in %s\n", i.stats.Accounts, i.stats.Groups, len(i.known),
		scan.Sub(start.Add(snapshot)).Round(time.Millisecond))
	// Gallery rows name their legacy profile, which the Library files map to a Studio model.
	files, err := i.fileEntries()
	if err != nil {
		return i.stats, fmt.Errorf("read legacy Library files: %w", err)
	}
	if err := i.gallery(ctx); err != nil {
		return i.stats, fmt.Errorf("read legacy gallery: %w", err)
	}
	if err := i.documents(ctx); err != nil {
		return i.stats, fmt.Errorf("read legacy documents: %w", err)
	}
	if err := i.shares(ctx); err != nil {
		return i.stats, fmt.Errorf("read legacy result links: %w", err)
	}
	if err := i.comparisons(ctx); err != nil {
		return i.stats, fmt.Errorf("read legacy comparisons: %w", err)
	}
	finish := time.Now()
	scanTime := finish.Sub(scan) - i.thumbnailTime - i.writeTime
	fmt.Fprintf(i.progress, "Read %d gallery rows (%d media, %d written) in %s\n", i.stats.GalleryRows, i.stats.Media, i.written,
		finish.Sub(scan).Round(time.Millisecond))
	if err := i.finish(ctx); err != nil {
		return i.stats, err
	}
	library := time.Now()
	records, err := i.library(ctx, hasPresets, files)
	if err != nil {
		return i.stats, err
	}
	if !i.dry {
		if err := i.libraryHistory(ctx); err != nil {
			return i.stats, fmt.Errorf("import legacy Library versions: %w", err)
		}
		if err := i.saveHashes(ctx); err != nil {
			return i.stats, err
		}
	}
	prune := time.Now()
	if !i.dry {
		fmt.Fprintf(i.progress, "Read %d Library records; removing records no longer in legacy\n", len(records))
		if err := i.prune(ctx, records); err != nil {
			return i.stats, err
		}
	}
	slog.Info("Legacy pass timings", "snapshot", snapshot, "setup", scan.Sub(start.Add(snapshot)), "scan", scanTime, "thumbnails", i.thumbnailTime,
		"writes", i.writeTime, "finish", library.Sub(finish), "library", prune.Sub(library), "prune", time.Since(prune))
	return i.stats, nil
}

func differentTarget(from, to string) error {
	legacy, err := os.Stat(filepath.Join(from, database))
	if err != nil {
		return fmt.Errorf("read legacy studio.sqlite: %w", err)
	}
	if err := os.MkdirAll(to, 0o700); err != nil {
		return err
	}
	dest, err := os.Stat(filepath.Join(to, database))
	if err == nil && os.SameFile(legacy, dest) {
		return errors.New("legacy and Studio Next database must be different files")
	}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func (i *importer) gallery(ctx context.Context) error {
	if err := i.source.db.QueryRowContext(ctx, "SELECT count(*) FROM studio_gallery").Scan(&i.rows); err != nil {
		return err
	}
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
		i.seen = append(i.seen, key)
		var item legacyItem
		if err := json.Unmarshal([]byte(value), &item); err != nil {
			reason := "invalid gallery record"
			// Naming the field shows which shape legacy wrote.
			var field *json.UnmarshalTypeError
			if errors.As(err, &field) {
				kind, _, _ := strings.Cut(field.Value, " ")
				reason += ": " + field.Field + " is " + kind
			}
			i.skip(reason, key)
			continue
		}
		if err := i.addItem(ctx, key, value, item); err != nil {
			return err
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return i.flush(ctx)
}

func (i *importer) addItem(ctx context.Context, key, value string, item legacyItem) error {
	if _, ok := i.owners[""]; !ok && item.OwnerID == "" {
		if err := i.addLocal(ctx); err != nil {
			return err
		}
	}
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
		i.skip("media owner missing from accounts", key)
		return nil
	}
	if item.Type != "image" && item.Type != "video" {
		i.skip("unsupported gallery media kind", key)
		return nil
	}
	i.finished[itemRef{item.OwnerID, first(item.ID, key)}] = true
	if item.JobID != "" {
		i.finished[itemRef{item.OwnerID, item.JobID}] = true
	}
	name, err := item.mediaName()
	if err != nil {
		i.skip("invalid media reference or file", key)
		return nil
	}
	if i.known[key].Deleted {
		i.skipDeleted(key, item)
		return nil
	}
	if item.ResultSet.ID != "" {
		ref := setRef{owner, "legacy:set:" + item.ResultSet.ID}
		if i.sets[ref] == "" {
			i.sets[ref] = strings.TrimSpace(item.ResultSet.Title)
		}
	}
	p := pendingItem{ref: store.LegacyRef{Key: key, ItemID: item.ID, Hash: rowHash(owner, value)}, item: item, name: name,
		record: item.record(owner, name)}
	p.record.Model = i.model(item.Model)
	if r := i.ran[p.record.Model]; r.name == "" {
		var settings struct{ ProfileName string }
		_ = json.Unmarshal(item.Settings, &settings)
		profile, _ := strings.CutPrefix(item.Model, "custom:")
		i.ran[p.record.Model] = ranModel{first(r.kind, item.Type), first(r.profile, profile), settings.ProfileName}
	}
	if !i.copy {
		p.record.Path = media.LegacyPrefix + name
	}
	i.pending = append(i.pending, p)
	up, err := legacyItem{ID: item.ID, Type: item.Type, URL: item.Upscale.URL}.mediaName()
	if err == nil && item.Upscale.Status == "done" {
		i.seen = append(i.seen, key+upscaleSuffix)
	}
	if err == nil && item.Upscale.Status == "done" && !i.known[key+upscaleSuffix].Deleted {
		// As Studio's own upscales: a hidden copy of the original's run, which the original links to.
		params, _ := json.Marshal(map[string]any{"upscale": map[string]any{"engine": item.Upscale.Engine, "quality": item.Upscale.Quality, "scale": item.Upscale.Scale}})
		record := store.Media{AccountID: owner, Kind: item.Type, Origin: p.record.Origin, OriginRef: p.record.OriginRef,
			OriginDetail: p.record.OriginDetail, Action: "upscale", Width: item.Upscale.Width, Height: item.Upscale.Height,
			MIME: mediaMIME(item.Type, up), Prompt: p.record.Prompt, Model: p.record.Model, Params: params, CreatedAt: p.record.CreatedAt,
			Verdict: "neutral", Tags: []string{}}
		if !i.copy {
			record.Path = media.LegacyPrefix + up
		}
		i.pending = append(i.pending, pendingItem{ref: store.LegacyRef{Key: key + upscaleSuffix, Hash: p.ref.Hash}, item: item, name: up,
			record: record, upscaleOf: key})
	}
	if len(i.pending) < thumbnailBatch {
		return nil
	}
	return i.flush(ctx)
}

// remap gives rows legacy has not changed since an older mapping the fields that mapping lacked.
// Studio edits stand, and a caption Studio wrote since stays.
func (i *importer) remap(ctx context.Context) error {
	err := i.writeBatches(ctx, len(i.remapped), func(tx *sql.Tx, n int) error {
		p := i.remapped[n]
		tags, err := json.Marshal(p.record.Tags)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE media SET legacy_hash=?1, origin=?2, origin_ref=?9, origin_detail=?10, action=iif(?11<>'', ?11, action),
			caption=iif(described='' AND ?3<>'', ?3, caption), tags=iif(described='' AND ?3<>'', ?4, tags),
			described=iif(described='' AND ?3<>'', ?5, described), model=?6, params=?7 WHERE id=?8`,
			p.ref.Hash, cmp.Or(p.record.Origin, store.OriginComposer), p.record.Caption, string(tags), store.LegacyDescribed, p.record.Model, string(p.record.Params), p.record.ID,
			p.record.OriginRef, p.record.OriginDetail, p.record.Action)
		if err == nil {
			i.synced[p.record.AccountID] = append(i.synced[p.record.AccountID], p.record.ID)
		}
		return err
	})
	i.remapped = i.remapped[:0]
	return err
}

// upscaleSuffix keys a legacy row's upscale, which legacy keeps on the row.
const upscaleSuffix = "#upscale"

// thumbnailBatch bounds the gallery rows held in memory while their thumbnails are made.
const thumbnailBatch = 64

// flush makes the pending rows' missing thumbnails in parallel, then records the rows in gallery order.
func (i *importer) flush(ctx context.Context) error {
	start := time.Now()
	if !i.dry && !i.copy {
		i.thumbnails(ctx)
	}
	// A shutdown stops the pass between batches; a thumbnail it cut short is not a failure.
	if err := ctx.Err(); err != nil {
		return err
	}
	written := time.Now()
	i.thumbnailTime += written.Sub(start)
	defer func() { i.writeTime += time.Since(written) }()
	for _, p := range i.pending {
		if err := i.add(ctx, p); err != nil {
			return err
		}
	}
	i.pending = i.pending[:0]
	if err := i.remap(ctx); err != nil {
		return err
	}
	for account, ids := range i.synced {
		i.files.Synced(account, ids)
	}
	clear(i.synced)
	return nil
}

// thumbnails runs ffmpeg, itself single-threaded, on at most half the processors so requests stay fast.
func (i *importer) thumbnails(ctx context.Context) {
	jobs := make(chan *pendingItem)
	var wg sync.WaitGroup
	for range min(max(runtime.GOMAXPROCS(0)/2, 1), 4) {
		wg.Go(func() {
			for p := range jobs {
				p.thumbnail = i.files.LegacyThumbnail(ctx, p.record)
			}
		})
	}
	paths := map[string]bool{}
	for n := range i.pending {
		p := &i.pending[n]
		if p.record.MIME == "" || i.current(p.ref) || paths[p.record.Path] {
			continue
		}
		paths[p.record.Path] = true
		if i.failed[p.ref.Key] == p.ref.Hash {
			p.thumbnail = media.ErrThumbnail
			continue
		}
		jobs <- p
	}
	close(jobs)
	wg.Wait()
}

func (i *importer) add(ctx context.Context, p pendingItem) error {
	item := p.item
	n, ok, err := i.store(ctx, p)
	if err != nil || !ok {
		return err
	}
	if p.upscaleOf != "" {
		i.upscales = append(i.upscales, upscale{itemRef{item.OwnerID, p.upscaleOf}, n})
		return nil
	}
	ref := itemRef{item.OwnerID, first(item.ID, p.ref.Key)}
	if _, exists := i.items[ref]; exists {
		i.mismatch("duplicate legacy media ID", p.ref.Key)
	}
	job := itemRef{item.OwnerID, item.JobID}
	i.items[ref] = n
	i.keys[itemRef{item.OwnerID, p.ref.Key}] = n
	if job.item != "" && i.jobs[job] == 0 {
		i.jobs[job] = n
	}
	if index, ok := item.outputIndex(); job.item != "" && ok {
		i.outputs[outputRef{job, index}] = n
	}
	i.stats.Media++
	if p.record.Verdict != "neutral" {
		i.stats.Verdicts++
	}
	if item.ParentItemID != "" || item.ParentJobID != "" {
		i.lineage = append(i.lineage, lineage{ref, itemRef{item.OwnerID, item.ParentItemID}, item.ParentJobID})
	}
	if i.stats.Media%100 == 0 {
		fmt.Fprintf(i.progress, "Processed %d media (%d written, %d skipped) of %d gallery rows\n", i.stats.Media, i.written, i.stats.Skipped, i.rows)
	}
	return nil
}

// store records a gallery row unless Studio already holds this version of it. Imports
// copy the original into Studio's storage; syncs reference it in the legacy media folder.
func (i *importer) store(ctx context.Context, p pendingItem) (int64, bool, error) {
	ref, record := p.ref, p.record
	if i.current(ref) {
		old := i.known[ref.Key]
		if remapped(old.Hash, ref.Hash) && !i.dry {
			record.ID = old.ID
			i.remapped = append(i.remapped, pendingItem{ref: ref, record: record})
		}
		return old.ID, true, nil
	}
	if record.MIME == "" {
		i.skip("unsupported media file extension", ref.Key)
		return 0, false, nil
	}
	file, err := i.source.media(p.name, i.copy)
	switch {
	case errors.Is(err, os.ErrNotExist):
		i.skip("media file missing", ref.Key)
		return 0, false, nil
	case errors.Is(err, os.ErrPermission):
		i.skip("media file inaccessible", ref.Key)
		return 0, false, nil
	case errors.Is(err, os.ErrInvalid):
		i.skip("invalid media reference or file", ref.Key)
		return 0, false, nil
	case err != nil:
		return 0, false, err
	}
	if i.dry {
		return int64(i.stats.Media + 1), true, nil
	}
	if i.copy {
		n, err := i.files.Import(ctx, ref, media.Input{Record: record, Body: file})
		if errors.Is(err, media.ErrThumbnail) {
			i.thumbnailFailed(p)
			return 0, false, nil
		}
		if err != nil {
			return 0, false, fmt.Errorf("copy and thumbnail legacy media record %d: %w", i.stats.Media+1, err)
		}
		i.synced[record.AccountID] = append(i.synced[record.AccountID], n)
		i.written++
		return n, true, nil
	}
	// A row Studio can't thumbnail is still recorded, so it can be seen and deleted in Studio.
	thumbless := errors.Is(p.thumbnail, media.ErrThumbnail)
	if p.thumbnail != nil && !thumbless {
		return 0, false, p.thumbnail
	}
	n, err := i.files.Reference(ctx, ref, record, thumbless)
	if errors.Is(err, media.ErrThumbnail) {
		// The thumbnail went after it was made, or another row's failed; a later pass retries.
		i.skip("media thumbnail failed", ref.Key+" ("+p.name+")")
		return 0, false, nil
	}
	if errors.Is(err, store.ErrLegacyDeleted) {
		i.skipDeleted(p.ref.Key, p.item)
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	if thumbless {
		i.note("media recorded without a thumbnail")
	}
	i.synced[record.AccountID] = append(i.synced[record.AccountID], n)
	i.written++
	return n, true, nil
}

// current reports whether Studio keeps its media for a gallery row as it is: legacy has not
// changed the row, or Studio holds its own copy of the original. A sync never repoints a copy
// at legacy, and an import replaces only a copy an earlier import made of an older row.
func (i *importer) current(ref store.LegacyRef) bool {
	old, ok := i.known[ref.Key]
	if !ok || old.Deleted {
		return false
	}
	same := old.Hash == ref.Hash || remapped(old.Hash, ref.Hash)
	if !strings.HasPrefix(old.Path, media.LegacyPrefix) {
		return !i.copy || old.Hash == "" || same
	}
	return !i.copy && same
}

func (item legacyItem) record(owner int64, name string) store.Media {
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
	// Legacy's Details named the file as it was stored; an import's copy keeps only a digest.
	params["fileName"], _ = json.Marshal(path.Base(name))
	// Details and Recreate read a run's settings by their Radiance names.
	var settings struct{ Steps, CFG, Width, Height float64 }
	_ = json.Unmarshal(item.Settings, &settings)
	named := func(key string, ok bool, value any) {
		if _, set := params[key]; ok && !set {
			params[key], _ = json.Marshal(value)
		}
	}
	named("num_inference_steps", settings.Steps > 0, int(settings.Steps))
	named("guidance_scale", settings.CFG > 0, settings.CFG)
	named("size", settings.Width > 0 && settings.Height > 0, fmt.Sprintf("%dx%d", int(settings.Width), int(settings.Height)))
	var at int64
	if parsed, err := time.Parse(time.RFC3339, first(item.CreatedAt, item.GalleryAt)); err == nil {
		at = parsed.UnixMilli()
	}
	// Legacy timed a run from its job's creation, which is the item's.
	if run := int64(item.Timing.RunMS); run > 0 && at > 0 {
		timing := store.Timing{QueuedAt: at, FinishedAt: at + run}
		if item.Timing.QueueMS != nil {
			started := at + int64(*item.Timing.QueueMS)
			timing.StartedAt, timing.FinishedAt = &started, started+run
		}
		params["timing"], _ = json.Marshal(timing)
	}
	raw, _ := json.Marshal(params)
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
	// Legacy's chat was LibreChat over MCP.
	var from store.Origin
	switch {
	case item.Uploaded && item.Source.URL != "":
		from = store.Origin{Kind: "import", Ref: item.Source.URL}
		if u, err := url.Parse(item.Source.URL); err == nil {
			from.Detail = u.Hostname()
		}
	case item.Uploaded:
		from.Kind = "upload"
	case (len(item.Dream) > 0 && string(item.Dream) != "null") || item.ResultSet.Source == "dream":
		from.Kind = "dream"
	case item.Chat.ConversationID != "":
		from = store.Origin{Kind: "mcp", Ref: item.Chat.ConversationID, Detail: "LibreChat"}
	}
	tags := []string{}
	for _, tag := range item.Caption.Tags {
		if tag, ok := tag.(string); ok && strings.TrimSpace(tag) != "" && !slices.Contains(tags, strings.TrimSpace(tag)) {
			tags = append(tags, strings.TrimSpace(tag))
		}
	}
	caption := strings.TrimSpace(item.Caption.Text)
	if caption == "" {
		tags = []string{}
	}
	return store.Media{AccountID: owner, Kind: item.Type, Width: item.Width, Height: item.Height, Duration: duration / 1000, MIME: mediaMIME(item.Type, name),
		Prompt: item.Prompt, Model: item.Model, Params: raw, SetID: set, CreatedAt: at, Verdict: verdict, Origin: from.Kind, OriginRef: from.Ref, OriginDetail: from.Detail, Caption: caption, Tags: tags,
		Title: first(item.ResultMetadata.Title, item.Title, item.ResultSet.Title), Notes: first(item.ResultMetadata.Notes, item.Notes, item.ResultSet.Context.Notes, item.ResultSet.Caption)}
}

// model names the Radiance model a legacy profile ("custom:<id>") ran, as Studio's media do,
// or returns id when no Library file maps it.
func (i *importer) model(id string) string {
	if profile, ok := strings.CutPrefix(id, "custom:"); ok && i.models[profile] != "" {
		return i.models[profile]
	}
	return id
}

// mismatch counts a legacy record Studio could not take as legacy has it, naming it by key
// where it has one.
func (i *importer) mismatch(reason, key string) {
	if i.stats.Mismatches == nil {
		i.stats.Mismatches, i.stats.MismatchKeys = map[string]int{}, map[string][]string{}
	}
	i.stats.Mismatches[reason]++
	if key != "" && len(i.stats.MismatchKeys[reason]) < maxKeys {
		i.stats.MismatchKeys[reason] = append(i.stats.MismatchKeys[reason], key)
	}
}

func (i *importer) note(reason string) {
	if i.stats.Info == nil {
		i.stats.Info = make(map[string]int)
	}
	i.stats.Info[reason]++
}

// skipDeleted passes over a row whose media Studio deleted; it stays deleted until legacy removes the row.
func (i *importer) skipDeleted(key string, item legacyItem) {
	i.stats.Skipped++
	i.note("media deleted in Studio Next")
	if i.deleted == nil {
		i.deleted = map[itemRef]bool{}
	}
	i.deleted[itemRef{item.OwnerID, first(item.ID, key)}] = true
	if item.JobID != "" {
		i.deleted[itemRef{item.OwnerID, item.JobID}] = true
	}
}

// thumbnailFailed skips a row whose thumbnail ffmpeg could not make until legacy changes it.
func (i *importer) thumbnailFailed(p pendingItem) {
	i.skip("media thumbnail failed", p.ref.Key+" ("+p.name+")")
	i.failures[p.ref.Key] = p.ref.Hash
}

func (i *importer) skip(reason, key string) {
	i.stats.Skipped++
	i.mismatch(reason, key)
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
		} else if child != 0 && parent == 0 && (i.deleted[link.parent] || i.deleted[itemRef{link.child.owner, link.parentJob}]) {
			i.note("media lineage to media deleted in Studio Next")
		} else {
			i.mismatch("unresolved media lineage", link.child.item)
		}
	}
	i.stats.Lineage = len(parents)
	if i.dry {
		return nil
	}
	// A set's title has its own hash, so Studio's rename stands until legacy renames the set.
	var titled []setRef
	for ref, title := range i.sets {
		if i.changed("set", fmt.Sprintf("%d:%s", ref.owner, ref.id), rowHash(title)) {
			titled = append(titled, ref)
		}
	}
	if err := i.writeBatches(ctx, len(titled), func(tx *sql.Tx, n int) error {
		ref := titled[n]
		if i.sets[ref] == "" {
			_, err := tx.ExecContext(ctx, "DELETE FROM set_titles WHERE account_id=? AND set_id=?", ref.owner, ref.id)
			return err
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO set_titles VALUES (?,?,?) ON CONFLICT(account_id,set_id) DO UPDATE SET title=excluded.title",
			ref.owner, ref.id, i.sets[ref])
		return err
	}); err != nil {
		return err
	}
	children := slices.Collect(maps.Values(i.items))
	err := i.writeBatches(ctx, len(children), func(tx *sql.Tx, n int) error {
		var parent *int64
		if id, ok := parents[children[n]]; ok {
			parent = &id
		}
		_, err := tx.ExecContext(ctx, "UPDATE media SET parent_id=?1 WHERE id=?2 AND parent_id IS NOT ?1", parent, children[n])
		return err
	})
	if err != nil {
		return err
	}
	err = i.writeBatches(ctx, len(i.upscales), func(tx *sql.Tx, n int) error {
		up, original := i.upscales[n].id, i.keys[i.upscales[n].original]
		if original == 0 {
			return nil
		}
		_, err := tx.ExecContext(ctx, "UPDATE media SET hidden=1, parent_id=?1 WHERE id=?2 AND (hidden=0 OR parent_id IS NOT ?1)", original, up)
		if err == nil {
			_, err = tx.ExecContext(ctx, "UPDATE media SET upscale_id=?1 WHERE id=?2 AND upscale_id IS NOT ?1", up, original)
		}
		return err
	})
	if err != nil {
		return err
	}
	return i.writeBatches(ctx, len(i.history), func(tx *sql.Tx, n int) error {
		r := i.history[n]
		_, err := tx.ExecContext(ctx, `INSERT INTO legacy_import_records VALUES (?,?,?,?)
			ON CONFLICT(source_key) DO UPDATE SET account_id=excluded.account_id,kind=excluded.kind,value=excluded.value
			WHERE (account_id,kind,value) IS NOT (excluded.account_id,excluded.kind,excluded.value)`,
			r.key, r.owner, r.kind, r.value)
		return err
	})
}

// writeBatch bounds each transaction, so a pass never holds Studio's single SQLite writer for long.
const writeBatch = 250

// writeBatches runs write for 0 to count-1 in transactions of up to writeBatch.
func (i *importer) writeBatches(ctx context.Context, count int, write func(*sql.Tx, int) error) error {
	for start := 0; start < count; start += writeBatch {
		err := i.db.Write(ctx, func(tx *sql.Tx) error {
			for n := start; n < min(start+writeBatch, count); n++ {
				if err := write(tx, n); err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			return err
		}
	}
	return nil
}

// importPreferences sets only the toggles legacy has, keeping Studio's others.
func (i *importer) importPreferences(ctx context.Context, id int64, off map[string]bool) error {
	data, err := json.Marshal(off)
	if err != nil {
		return err
	}
	return i.db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE accounts SET feature_off=json_patch(feature_off,?) WHERE id=?", string(data), id)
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
