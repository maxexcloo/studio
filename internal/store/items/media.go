// Package items holds what the gallery is made of: each finished item and the set it belongs to, from
// adding it to rating, marking, describing and deleting it, and the files that wait to go with it.
// Which of them a page lists is not its business.
package items

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// Store is what the database holds of items.
type Store struct{ db *database.DB }

// New is the items of db.
func New(db *database.DB) *Store { return &Store{db} }

type Media struct {
	ViewedAt *int64 `json:"viewedAt,omitempty"`
	Review   string `json:"review"`
	// Issue is what a report said was wrong with the item.
	Issue     string  `json:"issue,omitempty"`
	Hidden    bool    `json:"hidden,omitempty"`
	ID        int64   `json:"id"`
	AccountID int64   `json:"-"`
	Kind      string  `json:"kind"`
	Path      string  `json:"-"`
	Width     int     `json:"width"`
	Height    int     `json:"height"`
	Duration  float64 `json:"duration"`
	MIME      string  `json:"mime"`
	Prompt    string  `json:"prompt"`
	// Plain is what a prompt in a model's own format describes, as one line for people (h3.Shown),
	// empty where the prompt already reads as it is.
	Plain string `json:"plain,omitempty"`
	Model string `json:"model"`
	// Settings are what made the item; SourceMetadata is what an item no job made, such as an
	// import, arrived with, when it had any.
	Settings       provenance.Settings `json:"settings"`
	SourceMetadata json.RawMessage     `json:"sourceMetadata,omitempty"`
	ParentID       *int64              `json:"parentId,omitempty"`
	SetID          *int64              `json:"setId,omitempty"`
	Title          string              `json:"title"`
	Notes          string              `json:"notes"`
	Verdict        string              `json:"verdict"`
	CreatedAt      int64               `json:"createdAt"`
	// JobID is the job that made the item, so a page that sent it knows its results before the job says it is done.
	JobID *int64 `json:"jobId,omitempty"`
	// SetTitle is the set's own title, when it has one.
	SetTitle string `json:"setTitle,omitempty"`
	// SetNotes are the set's notes: what it was for, as whoever made it wrote them.
	SetNotes string `json:"setNotes,omitempty"`
	// ComparisonID is the newest comparison that includes this item or the job that made it.
	ComparisonID *int64 `json:"comparisonId,omitempty"`
	// ModelName is the model as its record names it, else Model as stored; LoRANames is each of
	// Settings.LoRAs by its stored name, likewise.
	ModelName string            `json:"modelName"`
	LoRANames map[string]string `json:"loraNames"`
	// Thumbhash is the thumbnail's ThumbHash in base64, a placeholder to show while it loads; empty
	// until Studio has made one.
	Thumbhash string `json:"thumbhash,omitempty"`
	// Bytes is what the original and its thumbnail take, set as media is stored.
	Bytes int64 `json:"-"`
	// Origin is who asked for the item, one of Origins.
	Origin string `json:"origin"`
	// OriginRef is what within the origin: a chat or MCP conversation (else the MCP token), a Dream
	// project, a comparison or an imported page's URL.
	OriginRef string `json:"originRef,omitempty"`
	// OriginDetail names where in its origin the work came from: the chat's title, the MCP client, such as
	// LibreChat, a site or a subreddit; for the composer, provenance.FixDetail or empty.
	OriginDetail string `json:"originDetail,omitempty"`
	// Action is what made the item from its parent, one of Actions.
	Action  string `json:"action,omitempty"`
	Caption string `json:"caption"`
	// Characters are the saved characters the item shows.
	Characters []int64  `json:"characters,omitempty"`
	Tags       []string `json:"tags"`
	// Fallback says why the run used another model than asked, as a job's does.
	Fallback string `json:"fallback,omitempty"`
	// Timing is set only on a single item that a job made.
	Timing *Timing `json:"timing,omitempty"`
	// History is the steps the prompt took, set only on a single item.
	History provenance.PromptHistory `json:"history,omitempty"`
	// RunTime is how long the job that made it ran, or that a legacy import recorded, in milliseconds.
	RunTime int64 `json:"runTime,omitempty"`
	// Stack is how many of its run's or chat's items a folded list's item stands for.
	Stack int `json:"stack,omitempty"`
	// Discard is why Dream set the item aside by itself, similar or glitch, set only as Discards lists it.
	Discard string `json:"discard,omitempty"`
	// Close is whether a search listed the item for holding most of its words rather than all.
	Close bool `json:"-"`
	// UpscaleID is the upscaled copy shown in this item's place: the latest its upscale jobs made
	// unless another was picked, and none when the original was.
	UpscaleID *int64 `json:"upscaleId,omitempty"`
	// UpscaleWidth and UpscaleHeight are the size of that copy.
	UpscaleWidth  int `json:"upscaleWidth,omitempty"`
	UpscaleHeight int `json:"upscaleHeight,omitempty"`
	// FileName and FileSize describe the original, set only on a single item.
	FileName string `json:"fileName,omitempty"`
	FileSize int64  `json:"fileSize,omitempty"`
	// FrameRate is a video's frames a second, set only on a single item.
	FrameRate float64 `json:"frameRate,omitempty"`
}

// Timing is when the job that made a result was queued, reached its provider and finished.
type Timing struct {
	QueuedAt   int64  `json:"queuedAt"`
	StartedAt  *int64 `json:"startedAt,omitempty"`
	FinishedAt int64  `json:"finishedAt"`
}

// MediaTiming finds the timing of the job that made a result, or that a legacy import recorded in
// its source metadata, or nil for media without either.
func (s *Store) MediaTiming(ctx context.Context, account, id int64) (*Timing, error) {
	var t Timing
	err := s.db.ReadDB.QueryRowContext(ctx, `SELECT j.created_at, j.started_at, j.updated_at FROM media m JOIN jobs j ON j.id = m.job_id
		WHERE m.account_id = ?1 AND m.id = ?2 AND j.status = 'done'
		UNION ALL SELECT source_metadata->>'$.timing.queuedAt', source_metadata->>'$.timing.startedAt', source_metadata->>'$.timing.finishedAt'
		FROM media WHERE account_id = ?1 AND id = ?2 AND source_metadata->>'$.timing.finishedAt' IS NOT NULL LIMIT 1`, account, id).
		Scan(&t.QueuedAt, &t.StartedAt, &t.FinishedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return &t, err
}

// mediaOwn names each of an item's own columns by table, as joins share some names.
const mediaOwn = `media.id, media.account_id, media.kind, media.path, media.width, media.height, media.duration, media.mime,
	media.prompt, media.model, media.settings, media.source_metadata, media.fallback, media.parent_id, media.set_id, media.job_id, media.created_at, media.title, media.notes,
	media.verdict, media.hidden, media.viewed_at, media.review, media.issue, media.origin,
	media.caption, media.tags, media.origin_ref, media.origin_detail, media.action, media.upscale_id, media.thumbhash,
	`

// mediaRest are what else scanMedia reads of an item, looked up by it, before who it shows.
const mediaRest = comparisonID + ", " + models.MediaNames + ", "

// importedRunTime is the run time a legacy import recorded.
const importedRunTime = `media.source_metadata->>'$.timing.finishedAt' - media.source_metadata->>'$.timing.startedAt', 0)`

// PagedColumns are the columns scanMedia reads, from media and Joins, but for who an item shows:
// finding that reads every character the account has, so showing does it once for a page.
const PagedColumns = mediaOwn + mediaJoined + "'[]'"

// mediaJoined are the columns of both that come from Joins, and mediaRest.
const mediaJoined = `coalesce(set_title, ''), coalesce(set_notes, ''), coalesce(upscale_width, 0), coalesce(upscale_height, 0),
	coalesce(job_time, ` + importedRunTime + ", " + mediaRest

// Joins finds an item's set, shown upscale and job once each. Their columns have names of their
// own, so a filter's bare ones still mean media's.
const Joins = `
	LEFT JOIN (SELECT id AS set_key, title AS set_title, notes AS set_notes FROM sets) ON set_key = media.set_id
	LEFT JOIN (SELECT id AS upscale_key, width AS upscale_width, height AS upscale_height FROM media) ON upscale_key = media.upscale_id
	LEFT JOIN (SELECT id AS job_key, iif(status = 'done' AND updated_at > started_at, updated_at - started_at, NULL) AS job_time FROM jobs) ON job_key = media.job_id`

const SelectPage = "SELECT " + PagedColumns + " FROM media" + Joins

// selectMedia reads one item whole.
const selectMedia = "SELECT " + mediaOwn + mediaJoined + mediaCharacters + " FROM media" + Joins

// mediaReturning are the columns scanMedia reads after a write, whose RETURNING can't join.
const mediaReturning = mediaOwn + `coalesce((SELECT title FROM sets WHERE id = media.set_id), ''), coalesce((SELECT notes FROM sets WHERE id = media.set_id), ''),
	coalesce((SELECT width FROM media u WHERE u.id = media.upscale_id), 0), coalesce((SELECT height FROM media u WHERE u.id = media.upscale_id), 0),
	coalesce((SELECT j.updated_at - j.started_at FROM jobs j WHERE j.id = media.job_id AND j.status = 'done' AND j.updated_at > j.started_at),
		` + importedRunTime + ", " + mediaRest + mediaCharacters

// Compared says a comparison includes the item or the job that made it.
const Compared = `(EXISTS (SELECT 1 FROM compared_media WHERE media_id = media.id)
	OR EXISTS (SELECT 1 FROM compared_media WHERE job_id = media.job_id))`

const comparisonID = `(SELECT max(comparison_id) FROM (SELECT comparison_id FROM compared_media WHERE media_id = media.id
	UNION ALL SELECT comparison_id FROM compared_media WHERE job_id = media.job_id))`

func scanMedia(row database.Scanner) (Media, error) {
	var m Media
	var settings, metadata, tags, loras, characters string
	err := row.Scan(&m.ID, &m.AccountID, &m.Kind, &m.Path, &m.Width, &m.Height, &m.Duration,
		&m.MIME, &m.Prompt, &m.Model, &settings, &metadata, &m.Fallback, &m.ParentID, &m.SetID, &m.JobID, &m.CreatedAt, &m.Title, &m.Notes, &m.Verdict, &m.Hidden, &m.ViewedAt, &m.Review, &m.Issue,
		&m.Origin, &m.Caption, &tags, &m.OriginRef, &m.OriginDetail, &m.Action, &m.UpscaleID, &m.Thumbhash, &m.SetTitle, &m.SetNotes, &m.UpscaleWidth, &m.UpscaleHeight, &m.RunTime, &m.ComparisonID, &m.ModelName, &loras, &characters)
	if err != nil {
		return m, err
	}
	m.Plain = h3.Shown(m.Prompt)
	if err := json.Unmarshal([]byte(loras), &m.LoRANames); err != nil {
		return m, err
	}
	if metadata != "{}" {
		m.SourceMetadata = json.RawMessage(metadata)
	}
	return m, errors.Join(json.Unmarshal([]byte(settings), &m.Settings), json.Unmarshal([]byte(characters), &m.Characters), json.Unmarshal([]byte(tags), &m.Tags))
}

func Insert(ctx context.Context, tx *sql.Tx, m *Media) error {
	m.CreatedAt = time.Now().UnixMilli()
	m.Tags = []string{}
	m.Plain = h3.Shown(m.Prompt)
	m.Origin = cmp.Or(m.Origin, provenance.OriginComposer)
	settings, err := json.Marshal(m.Settings)
	if err != nil {
		return err
	}
	metadata := cmp.Or(string(m.SourceMetadata), "{}")
	// An item without a title of its own takes its parent's, which the describer then keeps, else its
	// run's, else a placeholder, which are marked as written so a better one replaces them. So is
	// Dream's, which names the picture or idea a result came from.
	if err := tx.QueryRowContext(ctx, `
		WITH parent AS (SELECT title FROM media WHERE id = ?13 AND account_id = ?1 AND title <> ''),
			run AS (SELECT title FROM sets WHERE id = ?14 AND title <> '')
		INSERT INTO media (account_id, kind, path, width, height, duration, mime, prompt, model, settings, source_metadata, fallback, parent_id,
			set_id, created_at, title, title_auto, notes, hidden, bytes, origin, origin_ref, origin_detail, action, thumbhash)
		VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15,
			coalesce(nullif(?16, ''), (SELECT title FROM parent), (SELECT title FROM run), ?25),
			?20 = 'dream' OR ?16 = '' AND NOT EXISTS (SELECT 1 FROM parent),
			?17, ?18, nullif(?19, 0), ?20, ?21, ?22, ?23, ?24) RETURNING id, verdict, review, title`,
		m.AccountID, m.Kind, m.Path, m.Width, m.Height, m.Duration, m.MIME, m.Prompt, m.Model, string(settings), metadata, m.Fallback, m.ParentID,
		m.SetID, m.CreatedAt, m.Title, m.Notes, m.Hidden, m.Bytes, m.Origin, m.OriginRef, m.OriginDetail, m.Action, m.Thumbhash,
		placeholderTitle(m.Kind, m.Prompt, m.Origin, m.OriginDetail)).
		Scan(&m.ID, &m.Verdict, &m.Review, &m.Title); err != nil {
		return err
	}
	for _, lora := range m.Settings.LoRAs {
		if _, err := tx.ExecContext(ctx, "INSERT INTO media_loras(media_id, account_id, name) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
			m.ID, m.AccountID, lora.Name); err != nil {
			return err
		}
	}
	if m.Characters, err = keepCharacters(ctx, tx, m); err != nil {
		return err
	}
	var loras string
	if err := tx.QueryRowContext(ctx, "SELECT "+models.MediaNames+" FROM media WHERE id = ?", m.ID).Scan(&m.ModelName, &loras); err != nil {
		return err
	}
	return json.Unmarshal([]byte(loras), &m.LoRANames)
}

func (s *Store) Media(ctx context.Context, account, id int64) (Media, error) {
	return scanMedia(s.db.ReadDB.QueryRowContext(ctx, selectMedia+" WHERE account_id = ? AND id = ? AND deleted_at IS NULL", account, id))
}

// MediaFile reads only what serving an item's files needs: its path, kind, MIME type and ThumbHash.
func (s *Store) MediaFile(ctx context.Context, account, id int64) (Media, error) {
	m := Media{ID: id, AccountID: account}
	read, err := s.db.Prepared(ctx, "SELECT path, kind, mime, thumbhash FROM media WHERE account_id = ? AND id = ? AND deleted_at IS NULL")
	if err != nil {
		return m, err
	}
	return m, read.QueryRowContext(ctx, account, id).Scan(&m.Path, &m.Kind, &m.MIME, &m.Thumbhash)
}

// SetThumbhash records the ThumbHash of every item sharing a stored file.
func (s *Store) SetThumbhash(ctx context.Context, path, hash string) error {
	_, err := s.db.WriteDB.ExecContext(ctx, "UPDATE media SET thumbhash = ? WHERE path = ?", hash, path)
	return err
}

// FrameRate is the frames a second kept for the video file at path, 0 while none is.
func (s *Store) FrameRate(ctx context.Context, path string) (float64, error) {
	var rate float64
	err := s.db.ReadDB.QueryRowContext(ctx, "SELECT frame_rate FROM media WHERE path = ? LIMIT 1", path).Scan(&rate)
	return rate, err
}

func (s *Store) SetFrameRate(ctx context.Context, path string, rate float64) error {
	_, err := s.db.WriteDB.ExecContext(ctx, "UPDATE media SET frame_rate = ? WHERE path = ?", rate, path)
	return err
}

// MaxSelection caps the media one request may select.
const MaxSelection = 100

// ValidSelection reports whether ids holds 1 to MaxSelection unique positive IDs.
func ValidSelection(ids []int64) bool {
	if len(ids) == 0 || len(ids) > MaxSelection {
		return false
	}
	seen := map[int64]bool{}
	for _, id := range ids {
		if id <= 0 || seen[id] {
			return false
		}
		seen[id] = true
	}
	return true
}

// Visible gives the visible items a selection stands for, once each and in order: an upscaled copy
// stands for the item it belongs to. It fails with sql.ErrNoRows if any is missing or hidden.
func Visible(ctx context.Context, tx *sql.Tx, account int64, ids []int64) ([]int64, error) {
	rows, err := tx.QueryContext(ctx, `SELECT v.id FROM json_each(?1) j
		JOIN media m ON m.id = j.value AND m.account_id = ?2 AND m.deleted_at IS NULL
		JOIN media v ON v.id = CASE WHEN m.hidden = 1 AND m.action = 'upscale' THEN m.parent_id ELSE m.id END
			AND v.account_id = ?2 AND v.deleted_at IS NULL AND v.hidden = 0
		ORDER BY j.key`, JSONIDs(ids), account)
	if err != nil {
		return nil, err
	}
	found, err := database.Collect(rows, func(rows *sql.Rows) (int64, error) {
		var id int64
		return id, rows.Scan(&id)
	})
	if err != nil {
		return nil, err
	}
	if len(found) != len(ids) {
		return nil, sql.ErrNoRows
	}
	seen := make(map[int64]bool, len(found))
	return slices.DeleteFunc(found, func(id int64) bool {
		again := seen[id]
		seen[id] = true
		return again
	}), nil
}

// VisibleMedia reads the visible items the account's selection stands for (see Visible).
func (s *Store) VisibleMedia(ctx context.Context, account int64, ids []int64) ([]Media, error) {
	var items []Media
	err := s.db.Read(ctx, func(tx *sql.Tx) error {
		ids, err := Visible(ctx, tx, account, ids)
		if err != nil {
			return err
		}
		byID, err := MediaByID(ctx, tx, account, ids)
		for _, id := range ids {
			items = append(items, byID[id])
		}
		return err
	})
	return items, err
}

// MediaByID reads the account's media in one query, keyed by ID; missing items are absent.
func (s *Store) MediaByID(ctx context.Context, account int64, ids []int64) (map[int64]Media, error) {
	var byID map[int64]Media
	err := s.db.Read(ctx, func(tx *sql.Tx) (err error) {
		byID, err = MediaByID(ctx, tx, account, ids)
		return err
	})
	return byID, err
}

// MediaByID reads the account's media in one query for embedding, keyed by ID; missing items are absent.
func MediaByID(ctx context.Context, tx *sql.Tx, account int64, ids []int64) (map[int64]Media, error) {
	byID := make(map[int64]Media, len(ids))
	if len(ids) == 0 {
		return byID, nil
	}
	rows, err := tx.QueryContext(ctx, "SELECT "+PagedColumns+" FROM media JOIN json_each(?) ids ON ids.value = media.id"+Joins+" WHERE media.account_id = ? AND media.deleted_at IS NULL",
		JSONIDs(ids), account)
	if err != nil {
		return nil, err
	}
	found, err := database.Collect(rows, func(rows *sql.Rows) (Media, error) { return scanMedia(rows) })
	if err == nil {
		err = showing(ctx, tx, found)
	}
	for _, m := range found {
		byID[m.ID] = m
	}
	return byID, err
}

func JSONIDs(ids []int64) string {
	b, _ := json.Marshal(ids)
	return string(b)
}

// upscaleCopies picks an item and every upscaled copy it holds.
const upscaleCopies = `account_id = ? AND (id = ? OR (parent_id = ? AND action = 'upscale' AND hidden = 1))`

// DeleteMedia deletes an item and the upscaled copies it holds, queueing their files for removal.
func (s *Store) DeleteMedia(ctx context.Context, account, id int64) ([]string, error) {
	var paths []string
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		if err := forgetUpscale(ctx, tx, account, id); err != nil {
			return err
		}
		var err error
		paths, err = Delete(ctx, tx, upscaleCopies, account, id, id)
		if err == nil && len(paths) == 0 {
			err = sql.ErrNoRows
		}
		return err
	})
	return paths, err
}

// DeleteMediaAll is DeleteMedia for several items in one write, giving the ID and path of each item
// and copy deleted. It leaves out those the account has none of, or that went as another's copy.
func (s *Store) DeleteMediaAll(ctx context.Context, account int64, ids []int64) ([]Media, error) {
	var deleted []Media
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		for _, id := range ids {
			if err := forgetUpscale(ctx, tx, account, id); err != nil {
				return err
			}
			rows, err := tx.QueryContext(ctx, "DELETE FROM media WHERE "+upscaleCopies+" RETURNING id, path", account, id, id)
			if err != nil {
				return err
			}
			gone, err := database.Collect(rows, func(rows *sql.Rows) (m Media, err error) { return m, rows.Scan(&m.ID, &m.Path) })
			if err != nil {
				return err
			}
			for _, m := range gone {
				if err := queueGarbage(ctx, tx, []string{m.Path}); err != nil {
					return err
				}
			}
			deleted = append(deleted, gone...)
		}
		return nil
	})
	return deleted, err
}

// RetireMedia hides an item and the upscaled copies it holds for good and queues their files for removal,
// keeping the rows for what Dream and Taste learnt from them.
func (s *Store) RetireMedia(ctx context.Context, account, id int64) ([]string, error) {
	var paths []string
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		if err := forgetUpscale(ctx, tx, account, id); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `UPDATE media SET deleted_at = ? WHERE deleted_at IS NULL AND `+upscaleCopies+` RETURNING path`,
			time.Now().UnixMilli(), account, id, id)
		if err != nil {
			return err
		}
		if paths, err = database.Collect(rows, func(rows *sql.Rows) (string, error) {
			var path string
			return path, rows.Scan(&path)
		}); err != nil {
			return err
		}
		if len(paths) == 0 {
			return sql.ErrNoRows
		}
		return queueGarbage(ctx, tx, paths)
	})
	return paths, err
}

// forgetUpscale points an item showing the upscaled copy that is going at the newest one left.
func forgetUpscale(ctx context.Context, tx *sql.Tx, account, id int64) error {
	_, err := tx.ExecContext(ctx, `UPDATE media SET upscale_id = (SELECT max(c.id) FROM media c WHERE c.account_id = media.account_id
		AND c.parent_id = media.id AND c.action = 'upscale' AND c.hidden = 1 AND c.deleted_at IS NULL AND c.id <> ?1)
		WHERE account_id = ?2 AND upscale_id = ?1`, id, account)
	return err
}

// ShowUpscale shows one of an item's upscaled copies in its place, or the original when upscale is nil.
func (s *Store) ShowUpscale(ctx context.Context, account, id int64, upscale *int64) (Media, error) {
	return scanMedia(s.db.WriteDB.QueryRowContext(ctx, `UPDATE media SET upscale_id = ?1
		WHERE account_id = ?2 AND id = ?3 AND deleted_at IS NULL AND (?1 IS NULL OR EXISTS(SELECT 1 FROM media c
			WHERE c.id = ?1 AND c.account_id = ?2 AND c.parent_id = ?3 AND c.action = 'upscale' AND c.hidden = 1 AND c.deleted_at IS NULL))
		RETURNING `+mediaReturning, upscale, account, id))
}

// Upscale is one of an item's upscaled copies: the upscaler that made it, by its Radiance ID and
// its Library name when it has one, the long side or scale and any strength it asked for, its size
// and when it was made.
type Upscale struct {
	ID        int64    `json:"id"`
	Model     string   `json:"model"`
	ModelName string   `json:"modelName"`
	Target    int      `json:"target,omitempty"`
	Scale     int      `json:"scale,omitempty"`
	Strength  *float64 `json:"strength,omitempty"`
	Width     int      `json:"width"`
	Height    int      `json:"height"`
	CreatedAt int64    `json:"createdAt"`
}

// Upscales lists an item's upscaled copies, newest first, or fails with sql.ErrNoRows when the
// account has no such item.
func (s *Store) Upscales(ctx context.Context, account, id int64) ([]Upscale, error) {
	if _, err := s.Media(ctx, account, id); err != nil {
		return nil, err
	}
	rows, err := s.db.ReadDB.QueryContext(ctx, `SELECT c.id, coalesce(j.model, ''),
			coalesce((SELECT nullif(name, '') FROM library_names WHERE kind = 'model' AND alias = j.model), ''),
			coalesce(j.request ->> '$.target', 0), coalesce(j.request ->> '$.scale', 0), j.request ->> '$.strength', c.width, c.height, c.created_at
		FROM media c LEFT JOIN jobs j ON j.id = c.job_id
		WHERE c.account_id = ? AND c.parent_id = ? AND c.action = 'upscale' AND c.hidden = 1 AND c.deleted_at IS NULL
		ORDER BY c.id DESC`, account, id)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (Upscale, error) {
		var u Upscale
		return u, rows.Scan(&u.ID, &u.Model, &u.ModelName, &u.Target, &u.Scale, &u.Strength, &u.Width, &u.Height, &u.CreatedAt)
	})
}

// Delete deletes the media the condition picks and queues their files for removal.
func Delete(ctx context.Context, tx *sql.Tx, where string, args ...any) ([]string, error) {
	rows, err := tx.QueryContext(ctx, "DELETE FROM media WHERE "+where+" RETURNING path", args...)
	if err != nil {
		return nil, err
	}
	paths, err := database.Collect(rows, func(rows *sql.Rows) (string, error) {
		var path string
		return path, rows.Scan(&path)
	})
	if err != nil {
		return nil, err
	}
	return paths, queueGarbage(ctx, tx, paths)
}

func queueGarbage(ctx context.Context, tx *sql.Tx, paths []string) error {
	for _, path := range paths {
		if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO media_garbage VALUES (?)", path); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) MediaPathInUse(ctx context.Context, path string) (bool, error) {
	var exists bool
	err := s.db.ReadDB.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM media WHERE path = ? AND deleted_at IS NULL)", path).Scan(&exists)
	return exists, err
}

// MediaBefore lists stored media with IDs below before, newest first, leaving out videos kept
// as playing as they are. It reads only what making a display copy needs: each one's ID, path, kind
// and MIME type.
func (s *Store) MediaBefore(ctx context.Context, before int64, limit int) ([]Media, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, "SELECT id, path, kind, mime FROM media WHERE id < ? AND deleted_at IS NULL AND plays = 0 ORDER BY id DESC LIMIT ?", before, limit)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (Media, error) {
		var m Media
		err := rows.Scan(&m.ID, &m.Path, &m.Kind, &m.MIME)
		return m, err
	})
}

// SetPlays keeps that the video file at path plays everywhere as it is.
func (s *Store) SetPlays(ctx context.Context, path string) error {
	_, err := s.db.WriteDB.ExecContext(ctx, "UPDATE media SET plays = 1 WHERE path = ?", path)
	return err
}

func (s *Store) ListIDs(ctx context.Context, query string, args ...any) ([]int64, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (int64, error) {
		var id int64
		err := rows.Scan(&id)
		return id, err
	})
}

func (s *Store) Versions(ctx context.Context, account, item int64) ([]Media, error) {
	return s.Rows(ctx, `
		WITH RECURSIVE parents(id,parent_id) AS (
			SELECT id,parent_id FROM media WHERE id = ? AND account_id = ?
			UNION
			SELECT m.id,m.parent_id FROM media m JOIN parents p ON p.parent_id = m.id WHERE m.account_id = ?
		), family(id) AS (
			SELECT id FROM parents
			UNION
			SELECT m.id FROM media m JOIN family p ON p.id = m.parent_id WHERE m.account_id = ?
		)
		`+SelectPage+` WHERE id IN (SELECT id FROM family) AND hidden = 0 AND deleted_at IS NULL
		ORDER BY created_at, id`, item, account, account, account)
}

// Derived lists the account's results that took an item as a reference without being made from
// it, so they are not among its versions.
func (s *Store) Derived(ctx context.Context, account, item int64) ([]Media, error) {
	return s.Rows(ctx, `
		`+SelectPage+` WHERE account_id = ? AND parent_id IS NOT ? AND hidden = 0 AND deleted_at IS NULL
			AND id IN (SELECT m.id FROM job_references r JOIN media m ON m.job_id = r.job_id WHERE r.media_id = ?
				-- An item no job made, such as an import, keeps its references in its settings.
				UNION ALL SELECT id FROM media WHERE account_id = ? AND job_id IS NULL AND settings ->> '$.references' IS NOT NULL
					AND EXISTS (SELECT 1 FROM json_each(media.settings, '$.references') WHERE value ->> 'id' = ?))
		ORDER BY created_at, id`, account, item, item, account, item)
}

// Rows reads the items a query of PagedColumns lists.
func (s *Store) Rows(ctx context.Context, query string, args ...any) ([]Media, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	items, err := database.Collect(rows, func(rows *sql.Rows) (Media, error) { return scanMedia(rows) })
	if err != nil {
		return items, err
	}
	return items, showing(ctx, s.db.ReadDB, items)
}

func (s *Store) EditMedia(ctx context.Context, account, id int64, title, notes *string) (Media, error) {
	return scanMedia(s.db.WriteDB.QueryRowContext(ctx, `UPDATE media SET title = coalesce(?1,title), title_auto = title_auto AND ?1 IS NULL, notes = coalesce(?2,notes)
		WHERE account_id = ?3 AND id = ?4 AND deleted_at IS NULL RETURNING `+mediaReturning, title, notes, account, id))
}

// MaskedImage reports whether an image was made by an edit within a painted mask.
func (s *Store) MaskedImage(ctx context.Context, account, id int64) (bool, error) {
	var masked bool
	err := s.db.ReadDB.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM media m JOIN jobs j ON j.id = m.job_id
		WHERE m.id = ? AND m.account_id = ? AND json_extract(j.request, '$.mask') IS NOT NULL)`, id, account).Scan(&masked)
	return masked, err
}
