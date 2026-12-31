// Package jobs holds what Studio was asked to make: each job from when it is asked for to its results, its
// place in the line and what holds it there, and how long such work takes.
package jobs

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// Store is what the database holds of jobs.
type Store struct {
	db    *database.DB
	items *items.Store
}

// New is the jobs of db, whose results join items.
func New(db *database.DB, items *items.Store) *Store { return &Store{db, items} }

// UpscaleAfter is the upscale a job queues of each image it makes: its model and size ("2x", "4x"
// or a long side such as "2048"), each blank for the account's defaults at 2×, and its strength, nil
// for the account's.
type UpscaleAfter struct {
	Model    string
	Size     string
	Strength *float64
}

type Job struct {
	// SetID is the set the job's results join: a named or staged one it was admitted into, else
	// its group's, made when the group's first result arrives.
	SetID *int64 `json:"setId,omitempty"`
	// Staged says the set is Dream's, whose results stay hidden until kept.
	Staged bool `json:"-"`
	// Run names the set the job joins within its origin, such as a chat turn; admission finds or
	// makes it.
	Run string `json:"-"`
	// SetTitle and SetNotes are the title and notes of the set the job joins, which a new job gives
	// a set that has none.
	SetTitle string `json:"setTitle,omitempty"`
	SetNotes string `json:"setNotes,omitempty"`
	// Line is a waiting job's place in its account's line, counting from 1, and Moved says a
	// person moved it there, past where its origin and kind put it.
	Line  int  `json:"line,omitempty"`
	Moved bool `json:"-"`
	// GroupID joins jobs admitted together, or a chat run's on one model; a lone job is its own group.
	GroupID   int64 `json:"groupId"`
	Retryable bool  `json:"retryable"`
	// Temporary says Studio may run the failed job again by itself: it isn't a failure that would only recur.
	Temporary bool `json:"-"`
	// RetryAt is when Studio runs a failed job again by itself, in Unix milliseconds; unset when it won't.
	RetryAt int64 `json:"retryAt,omitempty"`
	// RetryOf is the job this one runs again, the first of its lineage; unset on a job's first run.
	RetryOf int64 `json:"retryOf,omitempty"`
	// RetryAttempts counts the automatic retries before this job in its lineage.
	RetryAttempts int `json:"-"`
	// Origin, OriginRef and OriginDetail say who asked for the work, as on Media, which its results keep.
	Origin       string `json:"origin"`
	OriginRef    string `json:"originRef,omitempty"`
	OriginDetail string `json:"originDetail,omitempty"`
	// Action is what the work does to its parent, one of Actions, which its results keep.
	Action string `json:"action,omitempty"`
	// Fallback says which model the job switched from, and why: "Switched from <model> after a
	// failure"; or, where a default is no longer served, which it switched to.
	Fallback  string              `json:"fallback,omitempty"`
	ID        int64               `json:"id"`
	AccountID int64               `json:"-"`
	Kind      string              `json:"kind"`
	Provider  provenance.Provider `json:"provider"`
	Model     string              `json:"model"`
	Prompt    string              `json:"prompt,omitempty"`
	// Title labels the job: its results' title, else the start of what the prompt describes, without
	// a model's prompt format.
	Title          string             `json:"title,omitempty"`
	RequestSummary *JobRequestSummary `json:"requestSummary,omitempty"`
	// Request is what Studio sends to Radiance, before Library expands its prompt and its
	// references join it as pictures.
	Request json.RawMessage `json:"-"`
	// References are the gallery images the job sends with its request, in order.
	References []provenance.Reference `json:"-"`
	// LoRATriggers maps a LoRA to the trigger words chosen for it, none when empty; a LoRA it
	// leaves out adds all of its words.
	LoRATriggers map[string][]string `json:"-"`
	// UpscaleAfter, when set, queues an upscale of each image the job makes.
	UpscaleAfter *UpscaleAfter `json:"-"`
	// Enhance names the Improve Prompt style the prompt is rewritten with just before it runs.
	Enhance string `json:"-"`
	// EnhanceAddOns are the Enhance add-ons the job runs with (see settings.AddOnGuides); nil follows the
	// model's guide and writes nothing more.
	EnhanceAddOns []string `json:"-"`
	// SetAside are the words Taste always includes that the job's request goes against, which its prompt leaves
	// out however it is rewritten.
	SetAside []string `json:"-"`
	// InParts says Chat can write the parts of a clip longer than its model makes in one go; never stored.
	InParts bool `json:"-"`
	// ResultTitle titles each result the job makes, in place of the describer's.
	ResultTitle string `json:"-"`
	// Draft says a bulk run made the job small, as Images Bulk Draft asks, which its results keep.
	Draft bool `json:"-"`
	// Characters are the saved characters the job shows, which its results keep. Before admission nil
	// is unsaid, which takes its parent's, and empty is none.
	Characters []int64 `json:"-"`
	// History is the steps the prompt took, read where the whole request is.
	History  provenance.PromptHistory `json:"-"`
	ParentID *int64                   `json:"parentId,omitempty"`
	Status   string                   `json:"status"`
	Progress int                      `json:"progress"`
	// Phase is what Radiance is doing with a running video: "sampling", "decoding" or "encoding";
	// never stored.
	Phase string `json:"phase,omitempty"`
	Error string `json:"error,omitempty"`
	// ErrorCode names a failure the app acts on: ErrorContent or ErrorMemory, else empty.
	ErrorCode string `json:"errorCode,omitempty"`
	// ErrorDetail is the failure as reported, before Error made it plain, for administrators only.
	ErrorDetail string `json:"-"`
	// Waiting is why Radiance holds the unfinished job before starting it, such as "Loading Krea 2".
	Waiting string `json:"waiting,omitempty"`
	// WaitCode is what Waiting says as a value the app acts on, empty when it waits for nothing.
	WaitCode   WaitCode    `json:"waitCode,omitempty"`
	RadianceID string      `json:"-"`
	ResultIDs  []int64     `json:"-"`
	Results    []JobResult `json:"results"`
	CreatedAt  int64       `json:"createdAt"`
	UpdatedAt  int64       `json:"updatedAt"`
	// StartedAt is when the provider took the job, zero until then.
	StartedAt int64 `json:"startedAt,omitempty"`
	// Speed is how the job shares Radiance's cards, a person's choice for its run: SpeedFull or
	// SpeedSide, else empty for radiance.gpu-use's.
	Speed string `json:"speed,omitempty"`
	// SideBySide reports that the queue runs or plans this job on one card beside local text; never stored.
	SideBySide bool `json:"sideBySide,omitempty"`
	// Member is the pool member the queue names for this run in place of Model; never stored.
	Member string `json:"-"`
}

// RewriteRun names the run whose jobs share the rewrites of their prompts: a chat's set, as its run is
// a group for each model, else the group. A set's is negative, as sets and jobs number apart.
func (j Job) RewriteRun() int64 {
	if j.Origin == "chat" && j.SetID != nil {
		return -*j.SetID
	}
	return cmp.Or(j.GroupID, j.ID)
}

// A job's ErrorCode: refused for its content, or short of memory, which a smaller size may fit.
const (
	ErrorContent = "content"
	ErrorMemory  = "memory"
)

// A job's Speed: SpeedFull runs it alone across both cards, SpeedSide on one beside text.
const (
	SpeedFull = "full-speed"
	SpeedSide = "side-by-side"
)

// WaitCode is what an unfinished job waits for, read from its Waiting as the job is read.
type WaitCode string

// A job's WaitCode. WaitModel is a model, to load or to finish its work.
const (
	WaitCard    WaitCode = "card"
	WaitIdle    WaitCode = "idle"
	WaitImages  WaitCode = "images"
	WaitMemory  WaitCode = "memory"
	WaitModel   WaitCode = "model"
	WaitPaused  WaitCode = "paused"
	WaitPrompt  WaitCode = "prompt"
	WaitStorage WaitCode = "storage"
	WaitWork    WaitCode = "work"
)

func (WaitCode) Choices() []WaitCode {
	return []WaitCode{WaitCard, WaitIdle, WaitImages, WaitMemory, WaitModel, WaitPaused, WaitPrompt, WaitStorage, WaitWork}
}

// waitCodes are the reasons that name no model, as internal/queue words them (its tests hold the two together).
var waitCodes = map[string]WaitCode{
	"":                                 WaitCode(""),
	"Paused After Repeated Failures":   WaitPaused,
	"Preparing Prompt":                 WaitPrompt,
	"Waiting for Images to Finish":     WaitImages,
	"Waiting for Memory":               WaitMemory,
	"Waiting for Other Work to Finish": WaitWork,
	"Waiting for Storage":              WaitStorage,
	"Waiting for Studio to Be Idle":    WaitIdle,
	"Waiting for a Graphics Card":      WaitCard,
}

func waitCodeOf(waiting string) WaitCode {
	if code, ok := waitCodes[waiting]; ok {
		return code
	}
	return WaitModel
}

// Speeds are the choices SpeedOf takes.
var Speeds = []string{"automatic", SpeedFull, SpeedSide}

// SpeedOf is the Speed a person's choice names, "automatic" or empty leaving it to
// radiance.gpu-use; ok is false for any other word.
func SpeedOf(choice string) (speed string, ok bool) {
	switch choice {
	case "", "automatic":
		return "", true
	case SpeedFull, SpeedSide:
		return choice, true
	}
	return "", false
}

// Route is the key a job's provider plugin is registered under: the kind, prefixed by the
// provider unless it is Radiance.
func (j Job) Route() string {
	if j.Provider == "" || j.Provider == provenance.ProviderRadiance {
		return j.Kind
	}
	return string(j.Provider) + "." + j.Kind
}

// Untaken reports a video Radiance hasn't taken yet.
func (j Job) Untaken() bool {
	return j.Kind == "video" && j.RadianceID == ""
}

// Background reports whether Studio started the job on its own (Dream): it waits behind people's
// work, runs at low priority and notifies nobody.
func (j Job) Background() bool { return j.Origin == "dream" }

// Unseen reports whether the job is a liked draft's upgrade (UpgradeOrigin), which no list, count or
// event shows.
func (j Job) Unseen() bool {
	return j.Origin == provenance.UpgradeOrigin.Kind && j.OriginRef == provenance.UpgradeOrigin.Ref
}

// JobResult is a result a job made, with what a thumbnail needs to show it.
type JobResult struct {
	ID     int64  `json:"id"`
	Kind   string `json:"kind"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

type JobRequestSummary struct {
	Size        *string `json:"size,omitempty"`
	AspectRatio *string `json:"aspectRatio,omitempty"`
	Seconds     *string `json:"seconds,omitempty"`
	Seed        *string `json:"seed,omitempty"`
	Steps       *int64  `json:"steps,omitempty"`
	Count       *int64  `json:"count,omitempty"`
	// NegativePrompt, Loras ("name:strength") and References (media IDs) are as the job asked.
	NegativePrompt *string  `json:"negativePrompt,omitempty"`
	Loras          []string `json:"loras,omitempty"`
	References     []int64  `json:"references,omitempty"`
}

// jobSets joins each job of a read to its set, whose columns it names apart from the job's own. A
// write's RETURNING can't join, so there ofSet reads the set instead.
const jobSets = ` LEFT JOIN (SELECT id AS set_key, staged AS set_staged, title AS set_title, notes AS set_notes FROM sets) ON set_key = jobs.set_id `

func ofSet(column string) string {
	return "(SELECT " + column + " FROM sets WHERE id = jobs.set_id)"
}

// jobFields are a job's columns but its request and Studio's settings for running it, with where its
// place in line and its set's columns are read from.
func jobFields(line, staged, title, notes string) string {
	return `id, account_id, kind, provider, model, parent_id, status, progress, error, radiance_id,
	(SELECT json_group_array(json_object('id', id, 'kind', kind, 'width', width, 'height', height) ORDER BY id) FROM media WHERE job_id = jobs.id AND deleted_at IS NULL), created_at, updated_at, set_id, coalesce(` + staged + `, 0), ` + line + `, jobs.lane IS NOT NULL,
	status IN ('failed','cancelled') AND NOT linked, coalesce(group_id, id), fallback, origin, origin_detail, origin_ref, action,
	substr(prompt, 1, 4096), nullif(size, ''), nullif(aspect_ratio, ''), nullif(seconds, ''), CAST(seed AS TEXT), steps, count,
	substr(nullif(negative_prompt, ''), 1, 4096), loras,
	(SELECT json_group_array(json_object('id', media_id, 'role', role, 'muted', json(iif(muted, 'true', 'false'))) ORDER BY position) FROM job_references WHERE job_id = jobs.id),
	temporary, retry_at, retry_attempts, waiting, error_detail, coalesce(started_at, 0), coalesce(retry_of, 0),
	coalesce(` + title + `, ''), coalesce(` + notes + `, ''), speed, error_code, characters`
}

// The columns after jobFields: all of a job, or without its request, which a list leaves out.
const (
	jobDetails = ", request, lora_triggers, upscale_after, upscale_model, upscale_size, upscale_strength, enhance, enhance_add_ons, result_title, draft, prompt_history, set_aside"
	jobSummary = ", 'null', '{}', 0, '', '', NULL, '', NULL, result_title, draft, '[]', '[]'"
)

var (
	// jobColumns and jobSummaryColumns read one job, counting its place in line. jobsColumns and
	// jobsSummaryColumns read many beside jobSets and leave their places 0, for lineUp to number at once.
	jobColumns         = jobFields(jobLineAt, ofSet("staged"), ofSet("title"), ofSet("notes")) + jobDetails
	jobSummaryColumns  = jobFields(jobLineAt, ofSet("staged"), ofSet("title"), ofSet("notes")) + jobSummary
	jobsColumns        = jobFields("0", "set_staged", "set_title", "set_notes") + jobDetails
	jobsSummaryColumns = jobFields("0", "set_staged", "set_title", "set_notes") + jobSummary
	// unlinedColumns are what a write to many jobs returns, their places in line left for lineUp too.
	unlinedColumns = jobFields("0", ofSet("staged"), ofSet("title"), ofSet("notes")) + jobSummary
)

func scanJob(row database.Scanner) (Job, error) {
	var j Job
	var s JobRequestSummary
	var results, loras, references, request, triggers, history, characters, aside string
	var addOns sql.NullString
	var upscale UpscaleAfter
	var upscaleAfter bool
	err := row.Scan(&j.ID, &j.AccountID, &j.Kind, &j.Provider, &j.Model, &j.ParentID, &j.Status, &j.Progress, &j.Error, &j.RadianceID, &results,
		&j.CreatedAt, &j.UpdatedAt, &j.SetID, &j.Staged, &j.Line, &j.Moved, &j.Retryable, &j.GroupID, &j.Fallback, &j.Origin,
		&j.OriginDetail, &j.OriginRef, &j.Action, &j.Prompt, &s.Size, &s.AspectRatio, &s.Seconds, &s.Seed, &s.Steps, &s.Count,
		&s.NegativePrompt, &loras, &references, &j.Temporary, &j.RetryAt, &j.RetryAttempts, &j.Waiting, &j.ErrorDetail, &j.StartedAt, &j.RetryOf, &j.SetTitle, &j.SetNotes, &j.Speed, &j.ErrorCode, &characters, &request, &triggers, &upscaleAfter, &upscale.Model, &upscale.Size, &upscale.Strength, &j.Enhance, &addOns, &j.ResultTitle, &j.Draft, &history, &aside)
	if err != nil {
		return j, err
	}
	j.WaitCode = waitCodeOf(j.Waiting)
	if upscaleAfter {
		j.UpscaleAfter = &upscale
	}
	j.Request, j.RequestSummary = json.RawMessage(request), &s
	if j.History, err = provenance.ReadPromptHistory(history); err != nil {
		return j, err
	}
	err = errors.Join(json.Unmarshal([]byte(results), &j.Results), json.Unmarshal([]byte(loras), &s.Loras),
		json.Unmarshal([]byte(references), &j.References), json.Unmarshal([]byte(triggers), &j.LoRATriggers), json.Unmarshal([]byte(characters), &j.Characters), json.Unmarshal([]byte(aside), &j.SetAside))
	if addOns.Valid {
		err = errors.Join(err, json.Unmarshal([]byte(addOns.String), &j.EnhanceAddOns))
	}
	for _, r := range j.Results {
		j.ResultIDs = append(j.ResultIDs, r.ID)
	}
	for _, ref := range j.References {
		s.References = append(s.References, ref.ID)
	}
	title := []rune(cmp.Or(j.ResultTitle, strings.Join(strings.Fields(h3.Descriptive(j.Prompt)), " ")))
	j.Title = string(title[:min(160, len(title))])
	return j, err
}

func (s *Store) Job(ctx context.Context, account, id int64) (Job, error) {
	return scanJob(s.db.ReadDB.QueryRowContext(ctx, "SELECT "+jobSummaryColumns+" FROM jobs WHERE account_id = ? AND id = ?", account, id))
}

// SetAside are the words the job that made an item set aside, none once that job is gone.
func (s *Store) SetAside(ctx context.Context, media int64) (words []string, err error) {
	var raw string
	err = s.db.ReadDB.QueryRowContext(ctx, "SELECT j.set_aside FROM media m JOIN jobs j ON j.id = m.job_id WHERE m.id = ?", media).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return words, cmp.Or(err, json.Unmarshal([]byte(raw), &words))
}

// LatestJob reads a job as it stands now: its newest retry, or the job itself when it never ran again.
func (s *Store) LatestJob(ctx context.Context, account, id int64) (Job, error) {
	return scanJob(s.db.ReadDB.QueryRowContext(ctx, "SELECT "+jobSummaryColumns+` FROM jobs WHERE account_id = ?1
		AND (id = ?2 OR retry_of = ?2) ORDER BY id DESC LIMIT 1`, account, id))
}

// AnyJob reads a job of any account's while OpenJobs lists it, for an administrator.
func (s *Store) AnyJob(ctx context.Context, actor, id int64) (Job, error) {
	var job Job
	err := s.db.Read(ctx, func(tx *sql.Tx) error {
		if err := accounts.RequireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		var err error
		job, err = scanJob(tx.QueryRowContext(ctx, "SELECT "+jobSummaryColumns+" FROM jobs WHERE id = ? AND "+openJob, id))
		return err
	})
	return job, err
}

// JobStatuses are the states a job may be in.
var JobStatuses = []string{"queued", "running", "cancelling", "done", "failed", "cancelled"}

func listJobsFilter(account, group, before int64, limit int, statuses ...string) (string, []any, bool) {
	where := []string{"account_id = ?", "id < ?", "archived_at IS NULL", "NOT " + provenance.UpgradeJobSQL}
	args := []any{account, before}
	if group != 0 {
		where = append(where, "coalesce(group_id,id) = ?")
		args = append(args, group)
	}
	if len(statuses) > 0 {
		var quoted []string
		for _, status := range statuses {
			if literal := "'" + status + "'"; slices.Contains(JobStatuses, status) && !slices.Contains(quoted, literal) {
				quoted = append(quoted, literal)
			}
		}
		if len(quoted) == 0 {
			return "", nil, false
		}
		where = append(where, "status IN ("+strings.Join(quoted, ",")+")")
	}
	args = append(args, limit)
	return "WHERE " + strings.Join(where, " AND ") + " ORDER BY id DESC LIMIT ?", args, true
}

// ListJobs pages an account's unarchived jobs a person may see (not Unseen) newest first, optionally only those in group (0 for any) or with the given statuses.
func (s *Store) ListJobs(ctx context.Context, account, group, before int64, limit int, statuses ...string) ([]Job, error) {
	filter, args, ok := listJobsFilter(account, group, before, limit, statuses...)
	if !ok {
		return []Job{}, nil
	}
	return s.jobs(ctx, jobsSummaryColumns, filter, args...)
}

// JobsFrom lists an account's unarchived jobs that one origin asked for, such as a conversation,
// newest first, optionally only those with the given statuses.
func (s *Store) JobsFrom(ctx context.Context, account int64, from provenance.Origin, limit int, statuses ...string) ([]Job, error) {
	wanted, err := json.Marshal(statuses)
	if err != nil {
		return nil, err
	}
	return s.jobs(ctx, jobsSummaryColumns, fromOrigin(from)+`
		AND (json_array_length(?) = 0 OR status IN (SELECT value FROM json_each(?))) ORDER BY id DESC LIMIT ?`,
		account, from.Kind, from.Ref, string(wanted), string(wanted), limit)
}

// fromOrigin keeps an account's unarchived jobs of one origin and reference, given in that order.
func fromOrigin(from provenance.Origin) string {
	where := "WHERE account_id = ? AND origin = ? AND origin_ref = ? AND archived_at IS NULL"
	if from.Ref != "" {
		// Naming the reference as set lets jobs_origin_ref, which indexes only set ones, find them.
		where += " AND origin_ref <> ''"
	}
	return where
}

// JobsByID returns the account's jobs matching ids (including archived jobs) and the jobs that ran
// them again, ordered by id.
func (s *Store) JobsByID(ctx context.Context, account int64, ids []int64) ([]Job, error) {
	if len(ids) == 0 {
		return []Job{}, nil
	}
	wanted, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	return s.jobs(ctx, jobsSummaryColumns, `WHERE account_id = ?1 AND (id IN (SELECT value FROM json_each(?2))
		OR retry_of IN (SELECT value FROM json_each(?2))) ORDER BY id`, account, string(wanted))
}

// Unfinished lists every account's jobs that haven't settled, without their places in line.
func (s *Store) Unfinished(ctx context.Context) ([]Job, error) {
	return s.unlined(ctx, jobsColumns, "WHERE status IN ('queued', 'running', 'cancelling') ORDER BY id")
}

// Stoppable lists the account's queued and running jobs, or every account's for 0,
// without their places in line.
func (s *Store) Stoppable(ctx context.Context, account int64) ([]Job, error) {
	return s.unlined(ctx, jobsColumns, "WHERE status IN ('queued', 'running') AND (?1 = 0 OR account_id = ?1) ORDER BY id", account)
}

// jobs lists jobs with their places in line.
func (s *Store) jobs(ctx context.Context, columns, filter string, args ...any) ([]Job, error) {
	jobs, err := s.unlined(ctx, columns, filter, args...)
	if err != nil {
		return nil, err
	}
	return jobs, lineUp(ctx, s.db.ReadDB, jobs)
}

// unlined is jobs without their places in line, for what doesn't read them, such as releasing, or
// numbers the line itself, as Waiting does.
func (s *Store) unlined(ctx context.Context, columns, filter string, args ...any) ([]Job, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, "SELECT "+columns+" FROM jobs"+jobSets+filter, args...)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (Job, error) { return scanJob(rows) })
}

// FollowsGuides reports whether the job follows its model's prompting guide.
func (j Job) FollowsGuides() bool {
	return j.EnhanceAddOns == nil || slices.Contains(j.EnhanceAddOns, settings.AddOnGuides)
}

// TakesGuideNegative reports whether the job adds its model's guide's negative prompt to its own.
func (j Job) TakesGuideNegative() bool {
	return j.FollowsGuides() || slices.Contains(j.EnhanceAddOns, settings.AddOnGuideNegative)
}

// latestPrompts is how many of an account's latest jobs a new scene is drawn apart from.
const latestPrompts = 200

// LatestPrompts are the prompts of an account's latest pictures and clips, wherever they were asked
// for, newest first. It reads the jobs themselves, whether or not the account keeps Recent Prompts, so
// that new ideas stay apart from them. A kind, image or video, gives those alone; "" gives both. One prompt run
// several times is given once, as takes of one request are no habit.
func LatestPrompts(ctx context.Context, tx *sql.Tx, account int64, kind string) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `SELECT prompt FROM jobs WHERE account_id=?1 AND kind IN ('image','video') AND (?2='' OR kind=?2) AND prompt!=''
		ORDER BY id DESC LIMIT ?3`, account, kind, latestPrompts)
	if err != nil {
		return nil, err
	}
	prompts, err := database.Collect(rows, func(rows *sql.Rows) (string, error) {
		var prompt string
		return prompt, rows.Scan(&prompt)
	})
	seen := map[string]bool{}
	return slices.DeleteFunc(prompts, func(prompt string) bool {
		had := seen[prompt]
		seen[prompt] = true
		return had
	}), err
}

// ShownCharacters are the characters a job shows: those chosen for it, its parent's where none were
// said, and those in the pictures and clips it is made from.
func (s *Store) ShownCharacters(ctx context.Context, j Job) (ids []int64, err error) {
	var items []int64
	if j.Characters == nil && j.ParentID != nil {
		items = append(items, *j.ParentID)
	}
	for _, ref := range j.References {
		if ref.Role != "audio" && ref.Role != "song" {
			items = append(items, ref.ID)
		}
	}
	err = s.db.Read(ctx, func(tx *sql.Tx) error {
		ids, err = characters.Shown(ctx, tx, j.AccountID, j.Characters, items)
		return err
	})
	return ids, err
}
