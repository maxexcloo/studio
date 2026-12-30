// Package jobs holds what Studio was asked to make: each job from when it is asked for to its results, its
// place in the line and what holds it there, and how long such work takes.
package jobs

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/h3"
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

// Tier is where a job's origin puts it in line: the composer's and other direct runs first, then
// Iterate's (the composer's with a trail), then Chat's and MCP's, then Dream's. jobTier is the same
// in SQL.
func (j Job) Tier() int {
	switch {
	case j.Origin == "composer" && j.OriginRef != "":
		return 1
	case j.Origin == "chat", j.Origin == "mcp":
		return 2
	case j.Origin == "dream":
		return 3
	}
	return 0
}

// Jumps reports whether a new job starts before a waiting one however long that has waited: a
// person's before Dream's, then an image before a video, then an earlier tier, unless a person
// moved the waiting one. laneOf is the same order in SQL.
func (j Job) Jumps(waiting Job) bool {
	if waiting.Moved {
		return false
	}
	if j.Background() != waiting.Background() {
		return waiting.Background()
	}
	if video := j.Kind == "video"; video != (waiting.Kind == "video") {
		return !video
	}
	return j.Tier() < waiting.Tier()
}

// laneOf is the lane a waiting job of table t starts in: the one a person moved it into, else a
// person's before Dream's, images before videos, then by tier. placeOf is its place within it: where
// a person moved it or groupJob put it, else after every earlier job.
func laneOf(t string) string {
	return strings.ReplaceAll(`coalesce(t.lane, (t.origin='dream')*8 + (t.kind='video')*4 +
		CASE WHEN t.origin='composer' AND t.origin_ref<>'' THEN 1 WHEN t.origin IN ('chat','mcp') THEN 2 WHEN t.origin='dream' THEN 3 ELSE 0 END)`, "t.", t+".")
}

func placeOf(t string) string {
	return strings.ReplaceAll(`CASE WHEN t.queue_position=0 THEN t.id*1024 ELSE t.queue_position END`, "t.", t+".")
}

// jobLine orders waiting jobs as they start.
var jobLine = laneOf("jobs") + "," + placeOf("jobs") + ",jobs.id"

// jobLineAt is a waiting job's place in its account's line, counting from 1; 0 for any other job.
var jobLineAt = `CASE WHEN jobs.status='queued' THEN 1 + (SELECT count(*) FROM jobs w WHERE w.account_id=jobs.account_id
	AND w.status='queued' AND (` + laneOf("w") + `,` + placeOf("w") + `,w.id) < (` + jobLine + `)) ELSE 0 END`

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
	jobDetails = ", request, lora_triggers, upscale_after, upscale_model, upscale_size, upscale_strength, enhance, enhance_add_ons, result_title, draft, prompt_history"
	jobSummary = ", 'null', '{}', 0, '', '', NULL, '', NULL, result_title, draft, '[]'"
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

// lineUp numbers the places in line of the jobs that wait, reading each account's line once: jobLineAt
// counts it again for every job.
func lineUp(ctx context.Context, db database.Querier, jobs []Job) error {
	accounts := map[int64]bool{}
	for _, job := range jobs {
		if job.Status == "queued" {
			accounts[job.AccountID] = true
		}
	}
	if len(accounts) == 0 {
		return nil
	}
	wanted, err := json.Marshal(slices.Collect(maps.Keys(accounts)))
	if err != nil {
		return err
	}
	rows, err := db.QueryContext(ctx, `SELECT id, row_number() OVER (PARTITION BY account_id ORDER BY `+jobLine+`) FROM jobs
		WHERE status='queued' AND account_id IN (SELECT value FROM json_each(?))`, string(wanted))
	if err != nil {
		return err
	}
	defer rows.Close()
	lines := map[int64]int{}
	for rows.Next() {
		var id int64
		var line int
		if err := rows.Scan(&id, &line); err != nil {
			return err
		}
		lines[id] = line
	}
	for i := range jobs {
		if jobs[i].Status == "queued" {
			jobs[i].Line = lines[jobs[i].ID]
		}
	}
	return rows.Err()
}

func scanJob(row database.Scanner) (Job, error) {
	var j Job
	var s JobRequestSummary
	var results, loras, references, request, triggers, history, characters string
	var addOns sql.NullString
	var upscale UpscaleAfter
	var upscaleAfter bool
	err := row.Scan(&j.ID, &j.AccountID, &j.Kind, &j.Provider, &j.Model, &j.ParentID, &j.Status, &j.Progress, &j.Error, &j.RadianceID, &results,
		&j.CreatedAt, &j.UpdatedAt, &j.SetID, &j.Staged, &j.Line, &j.Moved, &j.Retryable, &j.GroupID, &j.Fallback, &j.Origin,
		&j.OriginDetail, &j.OriginRef, &j.Action, &j.Prompt, &s.Size, &s.AspectRatio, &s.Seconds, &s.Seed, &s.Steps, &s.Count,
		&s.NegativePrompt, &loras, &references, &j.Temporary, &j.RetryAt, &j.RetryAttempts, &j.Waiting, &j.ErrorDetail, &j.StartedAt, &j.RetryOf, &j.SetTitle, &j.SetNotes, &j.Speed, &j.ErrorCode, &characters, &request, &triggers, &upscaleAfter, &upscale.Model, &upscale.Size, &upscale.Strength, &j.Enhance, &addOns, &j.ResultTitle, &j.Draft, &history)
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
		json.Unmarshal([]byte(references), &j.References), json.Unmarshal([]byte(triggers), &j.LoRATriggers), json.Unmarshal([]byte(characters), &j.Characters))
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

// listed is what a job's lists show of its request, read once as the job is saved.
type listed struct {
	prompt, negative, size, aspect, seconds, loras string
	seed, steps, count                             *int64
}

func listedOf(request json.RawMessage) listed {
	var r map[string]json.RawMessage
	_ = json.Unmarshal(request, &r)
	text := func(key string) string {
		var s string
		_ = json.Unmarshal(r[key], &s)
		return s
	}
	integer := func(key string) *int64 {
		var n int64
		if json.Unmarshal(r[key], &n) != nil {
			return nil
		}
		return &n
	}
	l := listed{prompt: text("prompt"), negative: text("negative_prompt"), size: text("size"), aspect: text("aspect_ratio"),
		seconds: text("seconds"), seed: integer("seed"), steps: cmp.Or(integer("num_inference_steps"), integer("steps")), count: integer("n")}
	// Audio and cloud requests ask for their length as a number of seconds named duration.
	for _, key := range []string{"seconds", "duration"} {
		var seconds json.Number
		if l.seconds == "" && json.Unmarshal(r[key], &seconds) == nil {
			l.seconds = seconds.String()
		}
	}
	var entries []json.RawMessage
	_ = json.Unmarshal(r["loras"], &entries)
	loras := []string{}
	for _, entry := range entries {
		var lora string
		if json.Unmarshal(entry, &lora) == nil {
			loras = append(loras, lora)
		}
	}
	data, _ := json.Marshal(loras)
	l.loras = string(data)
	return l
}

// CreateJobBatch saves jobs as one group in one transaction. admit, when set, checks each job
// before it is inserted and returns the job to insert, which may take another's place. link,
// when set, joins the saved jobs to their Dream card or comparison and marks them linked, since
// those run them again themselves.
func (s *Store) CreateJobBatch(ctx context.Context, jobs []Job, admit func(context.Context, *sql.Tx, int, Job) (Job, error),
	link func(context.Context, *sql.Tx, []Job) error) ([]Job, error) {
	return s.createJobs(ctx, jobs, admit, link, link != nil)
}

// CreateRecordedJobs saves jobs as CreateJobBatch does and has record note them in the same
// transaction, so none is saved without its record. They stay unlinked: whoever records them
// doesn't run them again.
func (s *Store) CreateRecordedJobs(ctx context.Context, jobs []Job, admit func(context.Context, *sql.Tx, int, Job) (Job, error),
	record func(context.Context, *sql.Tx, []Job) error) ([]Job, error) {
	return s.createJobs(ctx, jobs, admit, record, false)
}

func (s *Store) createJobs(ctx context.Context, jobs []Job, admit func(context.Context, *sql.Tx, int, Job) (Job, error),
	record func(context.Context, *sql.Tx, []Job) error, linked bool) ([]Job, error) {
	saved := make([]Job, 0, len(jobs))
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		now := time.Now().UnixMilli()
		for i, job := range jobs {
			job.CreatedAt = now
			if admit != nil {
				var err error
				if job, err = admit(ctx, tx, i, job); err != nil {
					return err
				}
				job.CreatedAt = now
			}
			// A job naming its run joins that run's group instead.
			if i > 0 && job.GroupID == 0 && job.Run == "" {
				job.GroupID = saved[0].GroupID
			}
			result, err := insertJob(ctx, tx, job, linked)
			if err != nil {
				return err
			}
			saved = append(saved, result)
		}
		if err := lineUp(ctx, tx, saved); err != nil {
			return err
		}
		if record == nil {
			return nil
		}
		return record(ctx, tx, saved)
	})
	return saved, err
}

// insertJob saves a queued job with its references, unless its parent is gone. Its place in line is
// left for lineUp, once every job of its batch is saved.
func insertJob(ctx context.Context, tx *sql.Tx, j Job, linked bool) (Job, error) {
	now := j.CreatedAt
	if now == 0 {
		now = time.Now().UnixMilli()
	}
	j.Origin = cmp.Or(j.Origin, provenance.OriginComposer)
	if j.SetID == nil && j.Run != "" {
		set, err := items.NamedSet(ctx, tx, j.AccountID, j.Origin, j.Run, now)
		if err != nil {
			return Job{}, err
		}
		j.SetID = &set
		// What one run queues across several calls is one group. A chat's is one for each model, so
		// Activity can pause, stop, move or speed up each by itself; a job that switched model stays
		// in the group it was asked in.
		if j.GroupID == 0 {
			err = tx.QueryRowContext(ctx, `SELECT coalesce(group_id, id) FROM jobs WHERE account_id = ? AND set_id = ?
				AND (? <> 'chat' OR model = ? AND (group_id IS NULL OR fallback = '')) ORDER BY id LIMIT 1`,
				j.AccountID, set, j.Origin, j.Model).Scan(&j.GroupID)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return Job{}, err
			}
		}
	}
	if j.SetID != nil && (j.SetTitle != "" || j.SetNotes != "") {
		if _, err := tx.ExecContext(ctx, "UPDATE sets SET title = iif(title = '', ?, title), notes = iif(notes = '', ?, notes) WHERE account_id = ? AND id = ?",
			j.SetTitle, j.SetNotes, j.AccountID, *j.SetID); err != nil {
			return Job{}, err
		}
	}
	l := listedOf(j.Request)
	triggers := []byte("{}")
	if len(j.LoRATriggers) > 0 {
		var err error
		if triggers, err = json.Marshal(j.LoRATriggers); err != nil {
			return j, err
		}
	}
	var upscale UpscaleAfter
	if j.UpscaleAfter != nil {
		upscale = *j.UpscaleAfter
	}
	addOns := addOnsColumn(j.EnhanceAddOns)
	characters, err := json.Marshal(append([]int64{}, j.Characters...))
	if err != nil {
		return j, err
	}
	var id int64
	if err := tx.QueryRowContext(ctx, `
		INSERT INTO jobs (account_id, kind, provider, model, request, parent_id, status, created_at, updated_at, set_id, linked, group_id,
			origin, origin_detail, origin_ref, action, fallback, lora_triggers, upscale_after, upscale_model, upscale_size, upscale_strength, enhance, enhance_add_ons, retry_attempts, prompt,
			negative_prompt, size, aspect_ratio, seconds, seed, steps, count, loras, result_title, retry_of, speed, draft, prompt_history, characters)
		SELECT ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, nullif(?, 0), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, nullif(?, 0), ?, ?, ?, ?
		WHERE ? IS NULL OR EXISTS (SELECT 1 FROM media WHERE id = ? AND account_id = ? AND deleted_at IS NULL)
		RETURNING id`, j.AccountID, j.Kind, cmp.Or(j.Provider, provenance.ProviderRadiance), j.Model, string(j.Request), j.ParentID, now, now, j.SetID, linked, j.GroupID,
		j.Origin, j.OriginDetail, j.OriginRef, j.Action, j.Fallback, string(triggers), j.UpscaleAfter != nil, upscale.Model, upscale.Size, upscale.Strength, j.Enhance, addOns, j.RetryAttempts, l.prompt, l.negative,
		l.size, l.aspect, l.seconds, l.seed, l.steps, l.count, l.loras, j.ResultTitle, j.RetryOf, j.Speed, j.Draft, j.History.Column(), string(characters),
		j.ParentID, j.ParentID, j.AccountID).Scan(&id); err != nil {
		return j, err
	}
	for i, ref := range j.References {
		if _, err := tx.ExecContext(ctx, "INSERT INTO job_references(job_id, position, media_id, role, muted) VALUES (?, ?, ?, ?, ?)",
			id, i, ref.ID, ref.Role, ref.Muted); err != nil {
			return j, err
		}
	}
	if err := groupJob(ctx, tx, id); err != nil {
		return j, err
	}
	return scanJob(tx.QueryRowContext(ctx, "SELECT "+jobsColumns+" FROM jobs"+jobSets+"WHERE id = ?", id))
}

// groupJob places a new Radiance image or video beside its lane's waiting jobs on the same model,
// so the line shows each model's work together, as the queue runs it: after the last of them, by
// sharing its place, or ahead of the lane when only a running job is on that model. A lane where a
// job a person moved waits keeps their order, and the new job goes last.
func groupJob(ctx context.Context, tx *sql.Tx, id int64) error {
	_, err := tx.ExecContext(ctx, `WITH lane AS MATERIALIZED (
			SELECT w.status, w.lane IS NOT NULL AS moved, `+placeOf("w")+` AS place,
				w.model=j.model AND w.kind=j.kind AND w.provider=j.provider AS alike
			FROM jobs j JOIN jobs w ON w.account_id=j.account_id AND w.status IN ('queued','running') AND w.id<>j.id
				AND `+laneOf("w")+`=`+laneOf("j")+` WHERE j.id=?1),
		beside AS (SELECT coalesce(max(place) FILTER (WHERE alike AND status='queued'),
			iif(max(alike), min(place) FILTER (WHERE status='queued')-1, NULL)) AS place
			FROM lane HAVING NOT coalesce(max(moved AND status='queued'), 0))
		UPDATE jobs SET queue_position=(SELECT place FROM beside)
		WHERE id=?1 AND provider='radiance' AND kind IN ('image','video') AND (SELECT place FROM beside) IS NOT NULL`, id)
	return err
}

// jobSet reads a job's set and whether it is staged. A run is what was submitted together,
// unless the job joins a set of its own, so a job without one makes its group's.
func jobSet(ctx context.Context, tx *sql.Tx, account, job int64) (int64, bool, error) {
	var set *int64
	var staged bool
	var group int64
	var origin string
	if err := tx.QueryRowContext(ctx, `SELECT set_id, coalesce((SELECT staged FROM sets WHERE id = jobs.set_id), 0), coalesce(group_id, id), iif(`+provenance.UpgradeJobSQL+`, 'composer', origin)
		FROM jobs WHERE account_id = ? AND id = ?`, account, job).Scan(&set, &staged, &group, &origin); err != nil {
		return 0, false, err
	}
	if set != nil {
		return *set, staged, nil
	}
	created, err := items.NewSet(ctx, tx, account, origin, false)
	if err == nil {
		_, err = tx.ExecContext(ctx, "UPDATE jobs SET set_id = ? WHERE account_id = ? AND coalesce(group_id, id) = ? AND set_id IS NULL", created, account, group)
	}
	return created, false, err
}

func (s *Store) Job(ctx context.Context, account, id int64) (Job, error) {
	return scanJob(s.db.ReadDB.QueryRowContext(ctx, "SELECT "+jobSummaryColumns+" FROM jobs WHERE account_id = ? AND id = ?", account, id))
}

// LatestJob reads a job as it stands now: its newest retry, or the job itself when it never ran again.
func (s *Store) LatestJob(ctx context.Context, account, id int64) (Job, error) {
	return scanJob(s.db.ReadDB.QueryRowContext(ctx, "SELECT "+jobSummaryColumns+` FROM jobs WHERE account_id = ?1
		AND (id = ?2 OR retry_of = ?2) ORDER BY id DESC LIMIT 1`, account, id))
}

// AnyJob reads any account's job, for an administrator.
func (s *Store) AnyJob(ctx context.Context, actor, id int64) (Job, error) {
	var job Job
	err := s.db.Read(ctx, func(tx *sql.Tx) error {
		if err := accounts.RequireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		var err error
		job, err = scanJob(tx.QueryRowContext(ctx, "SELECT "+jobSummaryColumns+" FROM jobs WHERE id = ?", id))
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

// retrying keeps the failed jobs whose automatic retry is waiting.
const retrying = "WHERE status = 'failed' AND retry_at > 0 AND archived_at IS NULL"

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

// ClaimResubmit reports whether a job may be sent again after a restart, marking that it was:
// each job is sent again at most once.
func (s *Store) ClaimResubmit(ctx context.Context, id int64) (bool, error) {
	result, err := s.db.WriteDB.ExecContext(ctx, "UPDATE jobs SET resubmitted = 1 WHERE id = ? AND resubmitted = 0", id)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n == 1, err
}

// ordered is a job's resubmitted while its provider may hold an order that costs money, whether or not
// its ID was saved: such a job is never sent again by itself.
const ordered = "2"

// MarkOrdered records that a running job's order is about to leave, before it does. It fails for a
// job no longer running, whose order must not leave.
func (s *Store) MarkOrdered(ctx context.Context, id int64) error {
	result, err := s.db.WriteDB.ExecContext(ctx, "UPDATE jobs SET resubmitted = "+ordered+" WHERE id = ? AND status = 'running'", id)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n == 0 {
		return cmp.Or(err, sql.ErrNoRows)
	}
	return nil
}

// ClearOrdered records that a job's provider refused its order, so it may be sent again.
func (s *Store) ClearOrdered(ctx context.Context, id int64) error {
	_, err := s.db.WriteDB.ExecContext(ctx, "UPDATE jobs SET resubmitted = 0 WHERE id = ? AND resubmitted = "+ordered, id)
	return err
}

// Ordered reports whether a job's order may have reached its provider (MarkOrdered).
func (s *Store) Ordered(ctx context.Context, id int64) (bool, error) {
	var sent bool
	err := s.db.ReadDB.QueryRowContext(ctx, "SELECT resubmitted = "+ordered+" FROM jobs WHERE id = ?", id).Scan(&sent)
	return sent, err
}

// RequeueUnsent puts the running jobs their provider gave no ID back to wait, as Studio stops:
// nothing holds them, so the next start sends them again in their turn. One already ordered stays
// running, for the next start to stop. Those in inParts keep when they started, as ForgetStart says.
func (s *Store) RequeueUnsent(ctx context.Context, inParts []int64) error {
	kept, err := json.Marshal(append([]int64{}, inParts...))
	if err != nil {
		return err
	}
	_, err = s.db.WriteDB.ExecContext(ctx, `UPDATE jobs SET status = 'queued', progress = 0, waiting = '',
		started_at = CASE WHEN id IN (SELECT value FROM json_each(?)) THEN started_at END WHERE status = 'running' AND radiance_id = '' AND resubmitted <> `+ordered, string(kept))
	return err
}

// ForgetStart clears when a job going back to wait started, so its run time leaves out the wait. A
// long clip that has made parts keeps it, as the next run goes on from them.
func (s *Store) ForgetStart(ctx context.Context, id int64) error {
	_, err := s.db.WriteDB.ExecContext(ctx, "UPDATE jobs SET started_at = NULL WHERE id = ?", id)
	return err
}

// StartJob records when the provider took the job, the start of its run time.
func (s *Store) StartJob(ctx context.Context, id int64) error {
	_, err := s.db.WriteDB.ExecContext(ctx, "UPDATE jobs SET started_at = ? WHERE id = ? AND started_at IS NULL", time.Now().UnixMilli(), id)
	return err
}

// FollowsGuides reports whether the job follows its model's prompting guide.
func (j Job) FollowsGuides() bool {
	return j.EnhanceAddOns == nil || slices.Contains(j.EnhanceAddOns, settings.AddOnGuides)
}

// addOnsColumn is a job's Enhance add-ons as stored: NULL when it follows the defaults.
func addOnsColumn(addOns []string) any {
	if addOns == nil {
		return nil
	}
	data, _ := json.Marshal(addOns)
	return string(data)
}

// UpdateJob records a job's state; the request it returns is the one it was given.
func (s *Store) UpdateJob(ctx context.Context, j Job) (Job, error) {
	if j.Status != "queued" && j.Status != "running" {
		j.Waiting = ""
	}
	updated, err := scanJob(s.db.WriteDB.QueryRowContext(ctx, `
		UPDATE jobs SET status = ?, progress = ?, error = ?, error_code = ?, error_detail = ?, radiance_id = ?, temporary = ?, waiting = ?, updated_at = ?
		WHERE id = ? AND account_id = ? RETURNING `+jobSummaryColumns,
		j.Status, j.Progress, j.Error, j.ErrorCode, j.ErrorDetail, j.RadianceID, j.Temporary, j.Waiting, time.Now().UnixMilli(), j.ID, j.AccountID))
	updated.Request, updated.LoRATriggers, updated.UpscaleAfter, updated.Enhance, updated.EnhanceAddOns, updated.SideBySide, updated.History =
		j.Request, j.LoRATriggers, j.UpscaleAfter, j.Enhance, j.EnhanceAddOns, j.SideBySide, j.History
	return updated, err
}

// SetRetry records a job's automatic retries: when it runs again, if it waits to, and how many its
// lineage has had.
func (s *Store) SetRetry(ctx context.Context, id, at int64, attempts int) error {
	_, err := s.db.WriteDB.ExecContext(ctx, "UPDATE jobs SET retry_at = ?, retry_attempts = ? WHERE id = ?", at, attempts, id)
	return err
}

// RetryingJobs are the failed jobs whose automatic retry is waiting.
func (s *Store) RetryingJobs(ctx context.Context) ([]Job, error) {
	return s.jobs(ctx, jobsSummaryColumns, retrying)
}

// RetargetJob moves a running job to another provider, kind, model, request, enhancement and
// fallback, clearing its remote ID, its order and when it started.
func (s *Store) RetargetJob(ctx context.Context, j Job) (Job, error) {
	l := listedOf(j.Request)
	return scanJob(s.db.WriteDB.QueryRowContext(ctx, `
		UPDATE jobs SET kind = ?, provider = ?, model = ?, request = ?, enhance = ?, enhance_add_ons = ?, fallback = ?, prompt = ?, negative_prompt = ?, size = ?, aspect_ratio = ?,
			seconds = ?, seed = ?, steps = ?, count = ?, loras = ?, prompt_history = ?, radiance_id = '', started_at = NULL,
			resubmitted = iif(resubmitted = `+ordered+`, 0, resubmitted), updated_at = ?
		WHERE id = ? AND account_id = ? AND status = 'running' RETURNING `+jobColumns,
		j.Kind, cmp.Or(j.Provider, provenance.ProviderRadiance), j.Model, string(j.Request), j.Enhance, addOnsColumn(j.EnhanceAddOns), j.Fallback, l.prompt, l.negative, l.size, l.aspect, l.seconds, l.seed,
		l.steps, l.count, l.loras, j.History.Column(), time.Now().UnixMilli(), j.ID, j.AccountID))
}

func (s *Store) CompleteJob(ctx context.Context, j Job, results []items.Media) (Job, error) {
	var completed Job
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		var parent *int64
		var from provenance.Origin
		var action, typed, negative, named, characters string
		// Results keep the prompt and negative prompt as asked, not the expanded ones Radiance ran.
		if err := tx.QueryRowContext(ctx, "SELECT parent_id, origin, origin_ref, origin_detail, action, prompt, negative_prompt, result_title, characters FROM jobs WHERE account_id = ? AND id = ?",
			j.AccountID, j.ID).Scan(&parent, &from.Kind, &from.Ref, &from.Detail, &action, &typed, &negative, &named, &characters); err != nil {
			return err
		}
		var shown []int64
		if err := json.Unmarshal([]byte(characters), &shown); err != nil {
			return err
		}
		if from == provenance.UpgradeOrigin {
			from = provenance.Origin{Kind: provenance.OriginComposer}
		}
		var set int64
		var staged bool
		var title string
		if j.Kind != "upscale" && len(results) > 0 {
			var err error
			if set, staged, err = jobSet(ctx, tx, j.AccountID, j.ID); err != nil {
				return err
			}
			if err = tx.QueryRowContext(ctx, "SELECT title FROM sets WHERE id = ?", set).Scan(&title); err != nil {
				return err
			}
		}
		ids := make([]int64, 0, len(results))
		for i := range results {
			results[i].AccountID, results[i].JobID = j.AccountID, &j.ID
			results[i].ParentID, results[i].Characters = parent, shown
			if typed != "" {
				if results[i].Prompt != typed {
					results[i].Settings.Sent = results[i].Prompt
				}
				results[i].Prompt = typed
				if sent := results[i].Settings.Negative; sent != "" && sent != negative {
					results[i].Settings.Negative, results[i].Settings.SentNegative = negative, sent
				}
			}
			if results[i].Origin == "" {
				results[i].Origin, results[i].OriginRef, results[i].OriginDetail = from.Kind, from.Ref, from.Detail
			}
			if results[i].Action == "" {
				results[i].Action = action
			}
			if results[i].Title == "" {
				results[i].Title = named
			}
			if j.Kind == "upscale" {
				results[i].Hidden = true
			} else {
				results[i].SetID, results[i].SetTitle, results[i].Hidden = &set, title, staged
			}
			if err := items.Insert(ctx, tx, &results[i]); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "DELETE FROM media_garbage WHERE path = ?", results[i].Path); err != nil {
				return err
			}
			ids = append(ids, results[i].ID)
		}
		// An upscale's copy joins the image's earlier ones as its latest; the copy of an image deleted
		// or retired while it ran is deleted too.
		if j.Kind == "upscale" && len(ids) == 1 {
			drop := parent == nil
			if !drop {
				res, err := tx.ExecContext(ctx, "UPDATE media SET upscale_id = ? WHERE account_id = ? AND id = ? AND deleted_at IS NULL", ids[0], j.AccountID, *parent)
				if err != nil {
					return err
				}
				n, err := res.RowsAffected()
				if err != nil {
					return err
				}
				drop = n == 0
			}
			if drop {
				if _, err := items.Delete(ctx, tx, "id = ?", ids[0]); err != nil {
					return err
				}
				ids = nil
			}
		}
		data, err := json.Marshal(ids)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE media SET (job_id, draft, prompt_history) = (SELECT id, draft, iif(kind = 'upscale', '[]', prompt_history) FROM jobs WHERE id = ?) WHERE id IN (SELECT value FROM json_each(?))", j.ID, string(data)); err != nil {
			return err
		}
		completed, err = scanJob(tx.QueryRowContext(ctx, `
			UPDATE jobs SET status = 'done', progress = 100, waiting = '', updated_at = ?
			WHERE id = ? AND account_id = ? AND status = 'running' RETURNING `+jobSummaryColumns,
			time.Now().UnixMilli(), j.ID, j.AccountID))
		return err
	})
	completed.Request, completed.LoRATriggers, completed.UpscaleAfter, completed.Enhance, completed.EnhanceAddOns = j.Request, j.LoRATriggers, j.UpscaleAfter, j.Enhance, j.EnhanceAddOns
	return completed, err
}

// latestPrompts is how many of an account's latest jobs a new scene is drawn apart from.
const latestPrompts = 200

// LatestPrompts are the prompts of an account's latest pictures and clips, wherever they were asked
// for, newest first. It reads the jobs themselves, whether or not the account keeps Recent Prompts, so
// that new ideas stay apart from them.
func LatestPrompts(ctx context.Context, tx *sql.Tx, account int64) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `SELECT prompt FROM jobs WHERE account_id=? AND kind IN ('image','video') AND prompt!=''
		ORDER BY id DESC LIMIT ?`, account, latestPrompts)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (string, error) {
		var prompt string
		return prompt, rows.Scan(&prompt)
	})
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
