package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/store"
)

type brief struct {
	Description string `json:"description"`
	Styles      string `json:"styles,omitempty"`
	Avoid       string `json:"avoid,omitempty"`
	// LoRAs are the project's favourite LoRAs, best first.
	LoRAs []string `json:"loras,omitempty"`
	// cast is the project's people as a model reads them (castLines), where one is told of them.
	cast []string
}

// span bounds a number a project's requests keep to.
type span struct {
	Min *float64 `json:"min,omitempty"`
	Max *float64 `json:"max,omitempty"`
}

// constraints are the request settings a project's cards keep to: a list allows only its values
// and an empty one any; NoLoRAs runs without LoRAs. A clip's length is
// limited in seconds, as Radiance requests have no frames field. Recipes names the saved recipes
// the project's own ideas run on, within its other limits.
type constraints struct {
	Recipes     []string        `json:"recipes,omitempty"`
	Models      []string        `json:"models,omitempty"`
	Aspects     []string        `json:"aspects,omitempty"`
	Resolutions sizes           `json:"resolutions,omitzero"`
	LoRAs       []string        `json:"loras,omitempty"`
	NoLoRAs     bool            `json:"noLoras,omitempty"`
	Transparent *bool           `json:"transparent,omitempty"`
	Ranges      map[string]span `json:"ranges,omitempty"`
}

// allows reports whether a project's cards may load a LoRA.
func (c constraints) allows(lora string) bool {
	return !c.NoLoRAs && (len(c.LoRAs) == 0 || slices.Contains(c.LoRAs, lora))
}

// runsOn reports whether a project's cards may run on any of models.
func (c constraints) runsOn(models []string) bool {
	return len(c.Models) == 0 || slices.ContainsFunc(models, func(m string) bool { return slices.Contains(c.Models, m) })
}

// sizes are the sizes a project allows for each kind, as WIDTHxHEIGHT.
type sizes struct {
	Image []string `json:"image,omitempty"`
	Video []string `json:"video,omitempty"`
}

func (s sizes) of(kind string) []string {
	if kind == "video" {
		return s.Video
	}
	return s.Image
}

// rangeParams maps a project range to its Radiance request field. Count applies to variations;
// a Dream card's job always makes one result.
var rangeParams = map[string]string{"steps": "num_inference_steps", "cfg": "guidance_scale", "seconds": "seconds", "count": "n"}

var resolution = regexp.MustCompile(`^[1-9][0-9]{1,4}x[1-9][0-9]{1,4}$`)

// lines is the brief as a model reads it: its description, then its style, what to avoid and its
// people where set.
func (b brief) lines() []string {
	lines := []string{"Brief: " + b.Description}
	if b.Styles != "" {
		lines = append(lines, "Style: "+b.Styles)
	}
	if b.Avoid != "" {
		lines = append(lines, "Avoid: "+b.Avoid)
	}
	return append(lines, b.cast...)
}

// options are the project settings beyond its name and brief text.
type options struct {
	LoRAs       []string    `json:"loras,omitempty"`
	Constraints constraints `json:"constraints"`
	// AnimationTheme is the motion direction for the project's animated images.
	AnimationTheme string `json:"animationTheme,omitempty"`
	TryOff         bool   `json:"tryOff,omitempty"`
	Cast           cast   `json:"cast,omitzero"`
}

type projectStats struct {
	Kept      int      `json:"kept"`
	Liked     int      `json:"liked"`
	Discarded int      `json:"discarded"`
	Missed    int      `json:"missed"`
	Review    *float64 `json:"review"`
	// Share is the project's part of Dream's project turns, from 0 to 1.
	Share float64 `json:"share"`
}

type project struct {
	ID             int64       `json:"id"`
	Name           string      `json:"name"`
	Brief          brief       `json:"brief"`
	Constraints    constraints `json:"constraints"`
	AnimationTheme string      `json:"animationTheme,omitempty"`
	Cast           cast        `json:"cast,omitzero"`
	// TryOff turns off Add & Try by Itself: what is added to the project is neither installed nor
	// tried by itself.
	TryOff bool `json:"tryOff"`
	// LocalTaste keeps the project's verdicts out of the account's taste.
	LocalTaste bool `json:"localTaste"`
	Favoured   bool `json:"favoured"`
	Enabled    bool `json:"enabled"`
	Archived   bool `json:"archived"`
	// NoModel says none of the models the project allows is left for Dream to use.
	NoModel bool  `json:"noModel"`
	Version int64 `json:"version"`
	Cards   int   `json:"cards"`
	// CoverIDs are the newest results to show on the project card, and Unseen how many ready cards
	// arrived since the visit before this one.
	CoverIDs []int64      `json:"coverIds"`
	Unseen   int          `json:"unseen"`
	Stats    projectStats `json:"stats"`
	// Close is, on making a project, the one already most like it, archived ones too.
	Close *closeProject `json:"close,omitempty"`
}

type closeProject struct {
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	Archived bool   `json:"archived"`
}

type projectInput struct {
	Name           string      `json:"name"`
	Brief          brief       `json:"brief"`
	Constraints    constraints `json:"constraints"`
	AnimationTheme string      `json:"animationTheme,omitempty"`
	Cast           cast        `json:"cast,omitzero"`
	TryOff         bool        `json:"tryOff,omitempty"`
	LocalTaste     bool        `json:"localTaste,omitempty"`
	// Favoured doubles the project's share of project turns.
	Favoured bool  `json:"favoured,omitempty"`
	Enabled  bool  `json:"enabled"`
	Version  int64 `json:"version,omitempty"`
}

// projectAction is what was done to a project: saved, archived, restored or its sources changed.
type projectAction struct {
	ID     int64  `json:"id"`
	Action string `json:"action"`
}

var projectChanged = events.Of[projectAction]("dream.project")

// maxDescription is the longest a brief's description may be, in bytes.
const maxDescription = 8192

func validNames(values []string, limit int) bool {
	return len(values) <= 20 && !slices.ContainsFunc(values, func(v string) bool { return strings.TrimSpace(v) == "" || len(v) > limit })
}

func (f *projectInput) valid() bool {
	f.Name = strings.TrimSpace(f.Name)
	f.Brief.Description = strings.TrimSpace(f.Brief.Description)
	f.Brief.Styles = strings.TrimSpace(f.Brief.Styles)
	f.Brief.Avoid = strings.TrimSpace(f.Brief.Avoid)
	c := f.Constraints
	for name, r := range c.Ranges {
		if rangeParams[name] == "" || (r.Min == nil && r.Max == nil) || (r.Min != nil && (*r.Min < 0 || *r.Min > 10000)) ||
			(r.Max != nil && (*r.Max < 0 || *r.Max > 10000)) || (r.Min != nil && r.Max != nil && *r.Min > *r.Max) {
			return false
		}
	}
	return f.Name != "" && utf8.RuneCountInString(f.Name) <= 100 && f.Brief.Description != "" &&
		len(f.Brief.Description) <= maxDescription && len(f.Brief.Styles) <= 2048 && len(f.Brief.Avoid) <= 2048 &&
		validNames(f.Brief.LoRAs, 256) && validNames(c.Recipes, 240) && validNames(c.Models, 256) && validNames(c.LoRAs, 256) &&
		!(c.NoLoRAs && len(c.LoRAs) > 0) && validSizes(c.Resolutions.Image) && validSizes(c.Resolutions.Video) &&
		!slices.ContainsFunc(c.Aspects, func(v string) bool { return !slices.Contains(taste.Orientations, v) }) &&
		len(f.AnimationTheme) <= 2048 && len(f.Cast.Characters) <= 20
}

func validSizes(values []string) bool {
	return validNames(values, 16) && !slices.ContainsFunc(values, func(v string) bool { return !resolution.MatchString(v) })
}

func (f projectInput) options() string {
	raw, _ := json.Marshal(options{LoRAs: f.Brief.LoRAs, Constraints: f.Constraints,
		AnimationTheme: f.AnimationTheme, TryOff: f.TryOff, Cast: f.Cast})
	return string(raw)
}

func (p project) input() projectInput {
	return projectInput{Name: p.Name, Brief: p.Brief, Constraints: p.Constraints,
		AnimationTheme: p.AnimationTheme, Cast: p.Cast, TryOff: p.TryOff, LocalTaste: p.LocalTaste, Favoured: p.Favoured, Enabled: p.Enabled}
}

const projectFields = "p.id,p.name,p.description,p.styles,p.avoid,p.options,p.local_taste,p.favoured,p.enabled,p.archived,p.version"

// projectCounts reads a project's card count, member stats, cover results and unseen ready cards.
const projectCounts = `,(SELECT count(*) FROM dream_cards c WHERE c.account_id=p.account_id AND c.project_id=p.id),
	(SELECT json_object('kept',count(CASE m.choice WHEN 'keep' THEN 1 END),'liked',count(CASE m.choice WHEN 'like' THEN 1 END),
		'discarded',count(CASE m.choice WHEN 'pass' THEN 1 END),'missed',count(CASE WHEN m.ai_score<=4 THEN 1 END),
		'review',avg(m.ai_score))
	 FROM dream_cards c JOIN dream_members m ON m.card_id=c.id WHERE c.account_id=p.account_id AND c.project_id=p.id),
	(SELECT json_group_array(media_id) FROM (SELECT m.media_id FROM dream_cards c JOIN dream_members m ON m.card_id=c.id
		JOIN media x ON x.id=m.media_id AND x.deleted_at IS NULL
		WHERE c.account_id=p.account_id AND c.project_id=p.id AND c.status!='withdrawn' AND m.choice!='pass' ORDER BY c.id DESC,m.media_id LIMIT 8)),
	(SELECT count(*) FROM dream_cards c WHERE c.account_id=p.account_id AND c.project_id=p.id AND c.status='ready'
		AND c.created_at>coalesce((SELECT since FROM dream_visits WHERE account_id=p.account_id),0))`

func scanProject(row interface{ Scan(...any) error }) (project, error) {
	var p project
	var raw, stats, covers []byte
	err := row.Scan(&p.ID, &p.Name, &p.Brief.Description, &p.Brief.Styles, &p.Brief.Avoid, &raw, &p.LocalTaste, &p.Favoured,
		&p.Enabled, &p.Archived, &p.Version, &p.Cards, &stats, &covers, &p.Unseen)
	if err != nil {
		return p, err
	}
	if err := json.Unmarshal(covers, &p.CoverIDs); err != nil {
		return p, err
	}
	var o options
	if err := json.Unmarshal(raw, &o); err != nil {
		return p, err
	}
	p.Brief.LoRAs, p.Constraints, p.AnimationTheme, p.TryOff, p.Cast = o.LoRAs, o.Constraints, o.AnimationTheme, o.TryOff, o.Cast
	if stats != nil {
		err = json.Unmarshal(stats, &p.Stats)
	}
	return p, err
}

func getProject(ctx context.Context, tx *sql.Tx, account, id int64) (project, error) {
	return scanProject(tx.QueryRowContext(ctx, "SELECT "+projectFields+projectCounts+`
		FROM dream_projects p WHERE p.account_id=? AND p.id=?`, account, id))
}

// Projects share Dream's project turns by how their results fare: kept
// and liked results over judged ones and the average review, both starting even; every active
// project keeps at least turnFloor of an equal share, and a favoured one weighs favouredWeight times.
const (
	turnFloor      = .5
	favouredWeight = 2
)

func turnShares(projects []project) map[int64]float64 {
	weight := func(p project) float64 {
		keep := float64(p.Stats.Kept+p.Stats.Liked+1) / float64(p.Stats.Kept+p.Stats.Liked+p.Stats.Discarded+2)
		review := 5.5
		if p.Stats.Review != nil {
			review = *p.Stats.Review
		}
		w := (keep + (review-1)/9) / 2
		if p.Favoured {
			w *= favouredWeight
		}
		return w
	}
	var active []project
	var total float64
	for _, p := range projects {
		if p.Enabled && !p.Archived {
			active = append(active, p)
			total += weight(p)
		}
	}
	out := map[int64]float64{}
	for _, p := range active {
		n := float64(len(active))
		out[p.ID] = (turnFloor + (1-turnFloor)*n*weight(p)/total) / n
	}
	return out
}

func activeProjects(ctx context.Context, tx *sql.Tx, account int64) ([]project, error) {
	rows, err := tx.QueryContext(ctx, "SELECT "+projectFields+projectCounts+`
		FROM dream_projects p WHERE p.account_id=? AND p.enabled AND NOT p.archived ORDER BY p.id`, account)
	if err != nil {
		return nil, err
	}
	return store.Collect(rows, func(rows *sql.Rows) (project, error) { return scanProject(rows) })
}

// withShares fills in each project's share of the account's project turns.
func withShares(ctx context.Context, tx *sql.Tx, account int64, list []project) error {
	active, err := activeProjects(ctx, tx, account)
	if err != nil {
		return err
	}
	shares := turnShares(active)
	for i := range list {
		list[i].Stats.Share = shares[list[i].ID]
	}
	return nil
}

// enabledProject picks the active project furthest below its share of the recent project cards,
// among those one of models may work for.
func enabledProject(ctx context.Context, tx *sql.Tx, account int64, models []string) (project, error) {
	active, err := activeProjects(ctx, tx, account)
	if err != nil {
		return project{}, err
	}
	active = slices.DeleteFunc(active, func(p project) bool { return !p.Constraints.runsOn(models) })
	if len(active) == 0 {
		return project{}, nil
	}
	shares := turnShares(active)
	recent := map[int64]float64{}
	var total float64
	rows, err := tx.QueryContext(ctx, `SELECT project_id FROM dream_cards WHERE account_id=? AND project_id IS NOT NULL ORDER BY id DESC LIMIT 50`, account)
	if err != nil {
		return project{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return project{}, err
		}
		recent[id]++
		total++
	}
	best, deficit := active[0], math.Inf(-1)
	for _, p := range active {
		had := 0.0
		if total > 0 {
			had = recent[p.ID] / total
		}
		if d := shares[p.ID] - had; d > deficit {
			best, deficit = p, d
		}
	}
	return best, rows.Err()
}

type projectsQuery struct {
	Archived string `json:"-" query:"archived"`
}

type projectList struct {
	Projects []project `json:"projects"`
}

func (s *service) projects(ctx context.Context, a store.Account, in projectsQuery) (projectList, error) {
	list, err := s.listProjects(ctx, a.ID, in.Archived == "true")
	s.markNoModel(ctx, a, list)
	return projectList{list}, err
}

// markNoModel marks the projects limited to models Dream no longer has. While Radiance can't list
// its models, nothing is known of them.
func (s *service) markNoModel(ctx context.Context, a store.Account, list []project) {
	if !slices.ContainsFunc(list, func(p project) bool { return len(p.Constraints.Models) > 0 }) {
		return
	}
	// A Radiance slow to answer doesn't hold the projects up.
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	r := &radianceModels{account: a}
	var models []string
	for _, kind := range []string{"image", "video"} {
		for _, provider := range []store.Provider{store.ProviderRadiance, store.ProviderCloud} {
			if !s.runs(ctx, kind, provider) || provider == store.ProviderCloud && !s.cloudAllowed(a) {
				continue
			}
			offered, err := r.selectable(ctx, s, kind, provider)
			if err != nil {
				return
			}
			models = append(models, offered...)
		}
	}
	for i := range list {
		list[i].NoModel = !list[i].Constraints.runsOn(models)
	}
}

func (s *service) listProjects(ctx context.Context, account int64, archived bool) ([]project, error) {
	list := []project{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+projectFields+projectCounts+`
			FROM dream_projects p WHERE p.account_id=? AND p.archived=? ORDER BY p.id`, account, archived)
		if err != nil {
			return err
		}
		list, err = store.Collect(rows, func(rows *sql.Rows) (project, error) { return scanProject(rows) })
		if err != nil {
			return err
		}
		return withShares(ctx, tx, account, list)
	})
	return list, err
}

func (s *service) project(ctx context.Context, a store.Account, in named) (project, error) {
	var target project
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		if target, err = getProject(ctx, tx, a.ID, in.ID); err != nil {
			return err
		}
		list := []project{target}
		err = withShares(ctx, tx, a.ID, list)
		target = list[0]
		return err
	})
	if err != nil {
		return target, err
	}
	list := []project{target}
	s.markNoModel(ctx, a, list)
	return list[0], nil
}

func (s *service) createProject(ctx context.Context, a store.Account, in projectInput) (project, error) {
	p, err := s.saveProject(ctx, a, 0, in)
	if err != nil {
		return project{}, err
	}
	// Says which project is already close, never blocking the new one.
	if close, err := s.closest(ctx, a.ID, p.ID, p.Name, p.Brief.Description); err == nil && close != nil {
		p.Close = &closeProject{close.ID, close.Name, close.Archived}
	}
	return p, nil
}

type projectEdit struct {
	named
	projectInput
}

func (s *service) editProject(ctx context.Context, a store.Account, in projectEdit) (project, error) {
	return s.saveProject(ctx, a, in.ID, in.projectInput)
}

func (s *service) saveProject(ctx context.Context, a store.Account, id int64, in projectInput) (project, error) {
	p, err := s.storeProject(ctx, a.ID, id, in, change{by: "you"})
	if errors.Is(err, plugin.ErrToolArguments) {
		err = plugin.ToolError{Message: "Provide a project name, brief, valid limits and the current version for edits"}
	}
	return p, err
}

// change names who changed a project (you, chat or dream) and why.
type change struct{ by, why string }

func (s *service) storeProject(ctx context.Context, account, id int64, input projectInput, by change) (project, error) {
	if !input.valid() || (id > 0 && input.Version <= 0) {
		return project{}, plugin.ErrToolArguments
	}
	var p project
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		p, err = writeProject(ctx, tx, account, id, input, by)
		return err
	})
	if err == nil {
		projectChanged.Publish(s.Publish, account, projectAction{p.ID, "saved"})
		s.signal(account)
	}
	return p, err
}

func writeProject(ctx context.Context, tx *sql.Tx, account, id int64, input projectInput, by change) (project, error) {
	if !input.valid() {
		return project{}, plugin.ErrToolArguments
	}
	// A name is refused only when it is new to the project, so projects that already share one still save.
	nameTaken := func() error {
		var taken bool
		err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM dream_projects WHERE account_id=? AND id!=? AND NOT archived
			AND lower(name)=lower(?))`, account, id, input.Name).Scan(&taken)
		if err == nil && taken {
			err = errNameTaken
		}
		return err
	}
	if id == 0 {
		if err := nameTaken(); err != nil {
			return project{}, err
		}
		if err := input.Cast.owned(ctx, tx, account, cast{}); err != nil {
			return project{}, err
		}
		err := tx.QueryRowContext(ctx, `INSERT INTO dream_projects(account_id,name,description,styles,avoid,options,local_taste,favoured,enabled)
			VALUES (?,?,?,?,?,?,?,?,?) RETURNING id`, account, input.Name, input.Brief.Description,
			input.Brief.Styles, input.Brief.Avoid, input.options(), input.LocalTaste, input.Favoured, input.Enabled).Scan(&id)
		if err != nil {
			return project{}, err
		}
		created, err := getProject(ctx, tx, account, id)
		if err != nil {
			return project{}, err
		}
		// Version 0 is the history's Created entry: who made the project and why.
		first := created
		first.Version = 0
		return created, rememberProject(ctx, tx, first, by)
	}
	existing, err := getProject(ctx, tx, account, id)
	if err != nil {
		return project{}, err
	}
	if existing.Archived || existing.Version != input.Version {
		return project{}, errConflict
	}
	if err := input.Cast.owned(ctx, tx, account, existing.Cast); err != nil {
		return project{}, err
	}
	if !strings.EqualFold(existing.Name, input.Name) {
		if err := nameTaken(); err != nil {
			return project{}, err
		}
	}
	if err := rememberProject(ctx, tx, existing, by); err != nil {
		return project{}, err
	}
	_, err = tx.ExecContext(ctx, `UPDATE dream_projects SET name=?,description=?,styles=?,avoid=?,options=?,local_taste=?,favoured=?,enabled=?,version=version+1
		WHERE account_id=? AND id=?`, input.Name, input.Brief.Description, input.Brief.Styles,
		input.Brief.Avoid, input.options(), input.LocalTaste, input.Favoured, input.Enabled, account, id)
	if err != nil {
		return project{}, err
	}
	if err := dropStale(ctx, tx, account); err != nil {
		return project{}, err
	}
	return getProject(ctx, tx, account, id)
}

func rememberProject(ctx context.Context, tx *sql.Tx, current project, by change) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO dream_project_versions(project_id,version,name,description,styles,avoid,enabled,
		options,local_taste,favoured,changed_by,why,changed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, current.ID, current.Version,
		current.Name, current.Brief.Description, current.Brief.Styles, current.Brief.Avoid, current.Enabled,
		current.input().options(), current.LocalTaste, current.Favoured, by.by, by.why, time.Now().UnixMilli())
	return err
}

func (s *service) archiveProject(ctx context.Context, a store.Account, in named) (plugin.None, error) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return archiveProject(ctx, tx, a.ID, in.ID, change{by: "you"})
	})
	if err == nil {
		projectChanged.Publish(s.Publish, a.ID, projectAction{in.ID, "archived"})
		s.signal(a.ID)
	}
	return plugin.None{}, err
}

func archiveProject(ctx context.Context, tx *sql.Tx, account, id int64, by change) error {
	current, err := getProject(ctx, tx, account, id)
	if err != nil {
		return err
	}
	if current.Archived {
		return errConflict
	}
	if err := rememberProject(ctx, tx, current, by); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "UPDATE dream_projects SET archived=1,enabled=0,version=version+1 WHERE id=?", id); err != nil {
		return err
	}
	return dropStale(ctx, tx, account)
}

func (s *service) undoProject(ctx context.Context, a store.Account, in named) (project, error) {
	var updated project
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		updated, err = revertProject(ctx, tx, a.ID, in.ID)
		return err
	})
	if err == nil {
		projectChanged.Publish(s.Publish, a.ID, projectAction{updated.ID, "restored"})
		s.signal(a.ID)
	}
	return updated, err
}

// revertProject undoes a project's latest change still standing. The change stays in its history
// as undone, holding what it had changed the project to; restoring a deleted project leaves none.
func revertProject(ctx context.Context, tx *sql.Tx, account, id int64) (project, error) {
	current, err := getProject(ctx, tx, account, id)
	if err != nil {
		return project{}, err
	}
	var p project
	var raw []byte
	var version int64
	err = tx.QueryRowContext(ctx, `SELECT version,name,description,styles,avoid,enabled,options,local_taste,favoured
		FROM dream_project_versions WHERE project_id=? AND version>0 AND NOT undone ORDER BY version DESC LIMIT 1`, id).
		Scan(&version, &p.Name, &p.Brief.Description, &p.Brief.Styles, &p.Brief.Avoid, &p.Enabled, &raw, &p.LocalTaste, &p.Favoured)
	if err != nil {
		return project{}, err
	}
	if current.Archived {
		_, err = tx.ExecContext(ctx, "DELETE FROM dream_project_versions WHERE project_id=? AND version=?", id, version)
	} else {
		_, err = tx.ExecContext(ctx, `UPDATE dream_project_versions SET undone=1,name=?,description=?,styles=?,avoid=?,enabled=?,options=?,
			local_taste=?,favoured=? WHERE project_id=? AND version=?`, current.Name, current.Brief.Description, current.Brief.Styles,
			current.Brief.Avoid, current.Enabled, current.input().options(), current.LocalTaste, current.Favoured, id, version)
	}
	if err != nil {
		return project{}, err
	}
	_, err = tx.ExecContext(ctx, `UPDATE dream_projects SET name=?,description=?,styles=?,avoid=?,enabled=?,options=?,local_taste=?,favoured=?,
		archived=0,version=version+1 WHERE id=?`, p.Name, p.Brief.Description, p.Brief.Styles, p.Brief.Avoid, p.Enabled, string(raw), p.LocalTaste, p.Favoured, id)
	if err != nil {
		return project{}, err
	}
	if err := dropStale(ctx, tx, account); err != nil {
		return project{}, err
	}
	return getProject(ctx, tx, account, id)
}

// projectChange is one entry of a project's changes log: who changed it, why, and what it was before.
// Created is the entry for the project's making, and Undone a change since undone, whose Fields
// are what it had changed.
type projectChange struct {
	Version  int64        `json:"version"`
	By       string       `json:"by"`
	Why      string       `json:"why,omitempty"`
	At       int64        `json:"at"`
	Fields   []string     `json:"fields"`
	Before   projectInput `json:"before"`
	Created  bool         `json:"created,omitempty"`
	Undone   bool         `json:"undone,omitempty"`
	Undoable bool         `json:"undoable"`
}

type projectHistory struct {
	Changes []projectChange `json:"changes"`
}

func (s *service) projectChanges(ctx context.Context, a store.Account, in named) (projectHistory, error) {
	changes := []projectChange{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		current, err := getProject(ctx, tx, a.ID, in.ID)
		if err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT version,changed_by,why,changed_at,undone,name,description,styles,avoid,enabled,options,local_taste,favoured
			FROM dream_project_versions WHERE project_id=? ORDER BY version DESC LIMIT 50`, in.ID)
		if err != nil {
			return err
		}
		defer rows.Close()
		// The project as each entry left it, walking back from now.
		left := current.input()
		after := fields(left, current.Archived)
		undoable := true
		for rows.Next() {
			var c projectChange
			var p project
			var raw []byte
			if err := rows.Scan(&c.Version, &c.By, &c.Why, &c.At, &c.Undone, &p.Name, &p.Brief.Description, &p.Brief.Styles, &p.Brief.Avoid,
				&p.Enabled, &raw, &p.LocalTaste, &p.Favoured); err != nil {
				return err
			}
			var o options
			if err := json.Unmarshal(raw, &o); err != nil {
				return err
			}
			p.Brief.LoRAs, p.Constraints, p.AnimationTheme, p.TryOff, p.Cast = o.LoRAs, o.Constraints, o.AnimationTheme, o.TryOff, o.Cast
			c.Before, c.Created, c.Fields = p.input(), c.Version == 0, []string{}
			before := fields(c.Before, false)
			if !c.Created {
				for _, key := range []string{"name", "brief", "constraints", "animationTheme", "cast", "tryOff", "localTaste", "favoured", "enabled", "archived"} {
					if string(before[key]) != string(after[key]) {
						c.Fields = append(c.Fields, key)
					}
				}
			}
			switch {
			case c.Undone:
				// Its row holds what it changed the project to, and it left the project as it found it.
				c.Before = left
			case !c.Created:
				c.Undoable, undoable = undoable, false
				left, after = c.Before, before
			}
			changes = append(changes, c)
		}
		return rows.Err()
	})
	return projectHistory{changes}, err
}

func fields(p projectInput, archived bool) map[string]json.RawMessage {
	p.Version = 0
	raw, _ := json.Marshal(p)
	var out map[string]json.RawMessage
	_ = json.Unmarshal(raw, &out)
	out["archived"], _ = json.Marshal(archived)
	out["localTaste"], _ = json.Marshal(p.LocalTaste)
	out["tryOff"], _ = json.Marshal(p.TryOff)
	return out
}
