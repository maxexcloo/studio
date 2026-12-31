// Package projects keeps Dream's projects, with their people, chats and sources.
package projects

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

const StaleAfter = 7 * 24 * time.Hour

// DropStale removes the account's waiting suggestions that can no longer be accepted: each holds
// its project as it was, so one whose project has since changed or gone would only fail. Only a
// restore suggests a project that is archived, and a merge's other project must still be there. One
// left unanswered for StaleAfter counts as declined, so old suggestions don't hold the Inbox full.
func DropStale(ctx context.Context, tx *sql.Tx, account int64) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM dream_proposals WHERE account_id=? AND status='pending' AND project_id IS NOT NULL
		AND (NOT EXISTS(SELECT 1 FROM dream_projects p WHERE p.id=dream_proposals.project_id AND p.archived=(dream_proposals.kind='restore')
			AND p.version=json_extract(dream_proposals.body,'$.version'))
		OR merge_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dream_projects p WHERE p.id=dream_proposals.merge_id AND NOT p.archived))`, account)
	if err != nil {
		return err
	}
	now := time.Now()
	_, err = tx.ExecContext(ctx, `UPDATE dream_proposals SET status='dismissed',reason='No answer in a week',decided_at=?
		WHERE account_id=? AND status='pending' AND created_at<?`, now.UnixMilli(), account, now.Add(-StaleAfter).UnixMilli())
	return err
}

var ProjectChanged = events.Of[wire.ProjectAction]("dream.project")

const ProjectFields = "p.id,p.name,p.description,p.styles,p.avoid,p.options,p.local_taste,p.favoured,p.enabled,p.archived,p.version"

// ProjectCounts reads a project's card count, member stats, cover results and unseen ready cards.
const ProjectCounts = `,(SELECT count(*) FROM dream_cards c WHERE c.account_id=p.account_id AND c.project_id=p.id),
	(SELECT json_object('kept',count(CASE m.choice WHEN 'keep' THEN 1 END),'liked',count(CASE m.choice WHEN 'like' THEN 1 END),
		'discarded',count(CASE m.choice WHEN 'pass' THEN 1 END),'missed',count(CASE WHEN m.ai_score<=4 THEN 1 END),
		'review',avg(m.ai_score))
	 FROM dream_cards c JOIN dream_members m ON m.card_id=c.id WHERE c.account_id=p.account_id AND c.project_id=p.id),
	(SELECT json_group_array(media_id) FROM (SELECT m.media_id FROM dream_cards c JOIN dream_members m ON m.card_id=c.id
		JOIN media x ON x.id=m.media_id AND x.deleted_at IS NULL
		WHERE c.account_id=p.account_id AND c.project_id=p.id AND c.status!='withdrawn' AND m.choice!='pass' ORDER BY c.id DESC,m.media_id LIMIT 8)),
	(SELECT count(*) FROM dream_cards c WHERE c.account_id=p.account_id AND c.project_id=p.id AND c.status='ready'
		AND c.created_at>coalesce((SELECT since FROM dream_visits WHERE account_id=p.account_id),0))`

func ScanProject(row interface{ Scan(...any) error }) (wire.Project, error) {
	var p wire.Project
	var raw, stats, covers []byte
	err := row.Scan(&p.ID, &p.Name, &p.Brief.Description, &p.Brief.Styles, &p.Brief.Avoid, &raw, &p.LocalTaste, &p.Favoured,
		&p.Enabled, &p.Archived, &p.Version, &p.Cards, &stats, &covers, &p.Unseen)
	if err != nil {
		return p, err
	}
	if err := json.Unmarshal(covers, &p.CoverIDs); err != nil {
		return p, err
	}
	var o wire.Options
	if err := json.Unmarshal(raw, &o); err != nil {
		return p, err
	}
	p.Brief.LoRAs, p.Constraints, p.AnimationTheme, p.TryOff, p.Cast = o.LoRAs, o.Constraints, o.AnimationTheme, o.TryOff, o.Cast
	if stats != nil {
		err = json.Unmarshal(stats, &p.Stats)
	}
	return p, err
}

func GetProject(ctx context.Context, tx *sql.Tx, account, id int64) (wire.Project, error) {
	return ScanProject(tx.QueryRowContext(ctx, "SELECT "+ProjectFields+ProjectCounts+`
		FROM dream_projects p WHERE p.account_id=? AND p.id=?`, account, id))
}

// Projects share Dream's project turns by how their results fare: kept
// and liked results over judged ones and the average review, both starting even; every active
// project keeps at least turnFloor of an equal share, and a favoured one weighs favouredWeight times.
const (
	turnFloor      = .5
	favouredWeight = 2
)

func turnShares(projects []wire.Project) map[int64]float64 {
	weight := func(p wire.Project) float64 {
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
	var active []wire.Project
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

func activeProjects(ctx context.Context, tx *sql.Tx, account int64) ([]wire.Project, error) {
	rows, err := tx.QueryContext(ctx, "SELECT "+ProjectFields+ProjectCounts+`
		FROM dream_projects p WHERE p.account_id=? AND p.enabled AND NOT p.archived ORDER BY p.id`, account)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (wire.Project, error) { return ScanProject(rows) })
}

// withShares fills in each project's share of the account's project turns.
func withShares(ctx context.Context, tx *sql.Tx, account int64, list []wire.Project) error {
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

// EnabledProject picks the active project furthest below its share of the recent project cards,
// among those one of models may work for.
func EnabledProject(ctx context.Context, tx *sql.Tx, account int64, models []string) (wire.Project, error) {
	active, err := activeProjects(ctx, tx, account)
	if err != nil {
		return wire.Project{}, err
	}
	active = slices.DeleteFunc(active, func(p wire.Project) bool { return !p.Constraints.RunsOn(models) })
	if len(active) == 0 {
		return wire.Project{}, nil
	}
	shares := turnShares(active)
	rows, err := tx.QueryContext(ctx, `SELECT project_id FROM dream_cards WHERE account_id=? AND project_id IS NOT NULL ORDER BY id DESC LIMIT 50`, account)
	if err != nil {
		return wire.Project{}, err
	}
	made, err := database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
	if err != nil {
		return wire.Project{}, err
	}
	recent := map[int64]float64{}
	for _, id := range made {
		recent[id]++
	}
	best, deficit := active[0], math.Inf(-1)
	for _, p := range active {
		had := 0.0
		if len(made) > 0 {
			had = recent[p.ID] / float64(len(made))
		}
		if d := shares[p.ID] - had; d > deficit {
			best, deficit = p, d
		}
	}
	return best, nil
}

type ProjectsQuery struct {
	Archived string `json:"-" query:"archived"`
}

func (s *Service) Projects(ctx context.Context, a accounts.Account, in ProjectsQuery) (wire.ProjectList, error) {
	list, err := s.listProjects(ctx, a.ID, in.Archived == "true")
	s.markNoModel(ctx, a, list)
	return wire.ProjectList{Projects: list}, err
}

// markNoModel marks the projects limited to models Dream no longer has. While Radiance can't list
// its models, nothing is known of them.
func (s *Service) markNoModel(ctx context.Context, a accounts.Account, list []wire.Project) {
	if !slices.ContainsFunc(list, func(p wire.Project) bool { return len(p.Constraints.Models) > 0 }) {
		return
	}
	// A Radiance slow to answer doesn't hold the projects up.
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	r := &core.RadianceModels{Account: a}
	var models []string
	for _, kind := range []string{"image", "video"} {
		for _, provider := range []provenance.Provider{provenance.ProviderRadiance, provenance.ProviderCloud} {
			if !s.Runs(ctx, kind, provider) || provider == provenance.ProviderCloud && !s.CloudAllowed(a) {
				continue
			}
			offered, err := r.Selectable(ctx, s.Service, kind, provider)
			if err != nil {
				return
			}
			models = append(models, offered...)
		}
	}
	for i := range list {
		list[i].NoModel = !list[i].Constraints.RunsOn(models)
	}
}

func (s *Service) listProjects(ctx context.Context, account int64, archived bool) ([]wire.Project, error) {
	list := []wire.Project{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+ProjectFields+ProjectCounts+`
			FROM dream_projects p WHERE p.account_id=? AND p.archived=? ORDER BY p.id`, account, archived)
		if err != nil {
			return err
		}
		list, err = database.Collect(rows, func(rows *sql.Rows) (wire.Project, error) { return ScanProject(rows) })
		if err != nil {
			return err
		}
		return withShares(ctx, tx, account, list)
	})
	return list, err
}

func (s *Service) Project(ctx context.Context, a accounts.Account, in wire.Named) (wire.Project, error) {
	var target wire.Project
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		if target, err = GetProject(ctx, tx, a.ID, in.ID); err != nil {
			return err
		}
		list := []wire.Project{target}
		err = withShares(ctx, tx, a.ID, list)
		target = list[0]
		return err
	})
	if err != nil {
		return target, err
	}
	list := []wire.Project{target}
	s.markNoModel(ctx, a, list)
	return list[0], nil
}

func (s *Service) CreateProject(ctx context.Context, a accounts.Account, in wire.ProjectInput) (wire.Project, error) {
	p, err := s.saveProject(ctx, a, 0, in)
	if err != nil {
		return wire.Project{}, err
	}
	// Says which project is already close, never blocking the new one.
	if close, err := s.Closest(ctx, a.ID, p.ID, p.Name, p.Brief.Description); err == nil && close != nil {
		p.Close = &wire.CloseProject{ID: close.ID, Name: close.Name, Archived: close.Archived}
	}
	return p, nil
}

func (s *Service) EditProject(ctx context.Context, a accounts.Account, in wire.ProjectEdit) (wire.Project, error) {
	return s.saveProject(ctx, a, in.ID, in.ProjectInput)
}

func (s *Service) saveProject(ctx context.Context, a accounts.Account, id int64, in wire.ProjectInput) (wire.Project, error) {
	p, err := s.StoreProject(ctx, a.ID, id, in, Change{By: "you"})
	if errors.Is(err, plugin.ErrToolArguments) {
		err = plugin.ToolError{Message: "Provide a project name, brief, valid limits and the current version for edits"}
	}
	return p, err
}

// Change names who changed a project (you, chat or dream) and why.
type Change struct{ By, Why string }

func (s *Service) StoreProject(ctx context.Context, account, id int64, input wire.ProjectInput, by Change) (wire.Project, error) {
	if !input.Valid() || (id > 0 && input.Version <= 0) {
		return wire.Project{}, plugin.ErrToolArguments
	}
	var p wire.Project
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		p, err = WriteProject(ctx, tx, account, id, input, by)
		return err
	})
	if err == nil {
		ProjectChanged.Publish(s.Publish, account, wire.ProjectAction{ID: p.ID, Action: "saved"})
		s.Signal(account)
	}
	return p, err
}

func WriteProject(ctx context.Context, tx *sql.Tx, account, id int64, input wire.ProjectInput, by Change) (wire.Project, error) {
	if !input.Valid() {
		return wire.Project{}, plugin.ErrToolArguments
	}
	// A name is refused only when it is new to the project, so projects that already share one still save.
	nameTaken := func() error {
		var taken bool
		err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM dream_projects WHERE account_id=? AND id!=? AND NOT archived
			AND lower(name)=lower(?))`, account, id, input.Name).Scan(&taken)
		if err == nil && taken {
			err = core.ErrNameTaken
		}
		return err
	}
	if id == 0 {
		if err := nameTaken(); err != nil {
			return wire.Project{}, err
		}
		if err := castOwned(ctx, tx, account, input.Cast, wire.Cast{}); err != nil {
			return wire.Project{}, err
		}
		err := tx.QueryRowContext(ctx, `INSERT INTO dream_projects(account_id,name,description,styles,avoid,options,local_taste,favoured,enabled)
			VALUES (?,?,?,?,?,?,?,?,?) RETURNING id`, account, input.Name, input.Brief.Description,
			input.Brief.Styles, input.Brief.Avoid, input.Options(), input.LocalTaste, input.Favoured, input.Enabled).Scan(&id)
		if err != nil {
			return wire.Project{}, err
		}
		created, err := GetProject(ctx, tx, account, id)
		if err != nil {
			return wire.Project{}, err
		}
		// Version 0 is the history's Created entry: who made the project and why.
		first := created
		first.Version = 0
		return created, rememberProject(ctx, tx, first, by)
	}
	existing, err := GetProject(ctx, tx, account, id)
	if err != nil {
		return wire.Project{}, err
	}
	if existing.Archived || existing.Version != input.Version {
		return wire.Project{}, core.ErrConflict
	}
	if err := castOwned(ctx, tx, account, input.Cast, existing.Cast); err != nil {
		return wire.Project{}, err
	}
	if !strings.EqualFold(existing.Name, input.Name) {
		if err := nameTaken(); err != nil {
			return wire.Project{}, err
		}
	}
	if err := rememberProject(ctx, tx, existing, by); err != nil {
		return wire.Project{}, err
	}
	_, err = tx.ExecContext(ctx, `UPDATE dream_projects SET name=?,description=?,styles=?,avoid=?,options=?,local_taste=?,favoured=?,enabled=?,version=version+1
		WHERE account_id=? AND id=?`, input.Name, input.Brief.Description, input.Brief.Styles,
		input.Brief.Avoid, input.Options(), input.LocalTaste, input.Favoured, input.Enabled, account, id)
	if err != nil {
		return wire.Project{}, err
	}
	if err := DropStale(ctx, tx, account); err != nil {
		return wire.Project{}, err
	}
	return GetProject(ctx, tx, account, id)
}

func rememberProject(ctx context.Context, tx *sql.Tx, current wire.Project, by Change) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO dream_project_versions(project_id,version,name,description,styles,avoid,enabled,
		options,local_taste,favoured,changed_by,why,changed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, current.ID, current.Version,
		current.Name, current.Brief.Description, current.Brief.Styles, current.Brief.Avoid, current.Enabled,
		current.Input().Options(), current.LocalTaste, current.Favoured, by.By, by.Why, time.Now().UnixMilli())
	return err
}

func (s *Service) ArchiveProject(ctx context.Context, a accounts.Account, in wire.Named) (plugin.None, error) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return ArchiveProject(ctx, tx, a.ID, in.ID, Change{By: "you"})
	})
	if err == nil {
		ProjectChanged.Publish(s.Publish, a.ID, wire.ProjectAction{ID: in.ID, Action: "archived"})
		s.Signal(a.ID)
	}
	return plugin.None{}, err
}

func ArchiveProject(ctx context.Context, tx *sql.Tx, account, id int64, by Change) error {
	current, err := GetProject(ctx, tx, account, id)
	if err != nil {
		return err
	}
	if current.Archived {
		return core.ErrConflict
	}
	if err := rememberProject(ctx, tx, current, by); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "UPDATE dream_projects SET archived=1,enabled=0,version=version+1 WHERE id=?", id); err != nil {
		return err
	}
	return DropStale(ctx, tx, account)
}

func (s *Service) UndoProject(ctx context.Context, a accounts.Account, in wire.Named) (wire.Project, error) {
	var updated wire.Project
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		updated, err = RevertProject(ctx, tx, a.ID, in.ID)
		return err
	})
	if err == nil {
		ProjectChanged.Publish(s.Publish, a.ID, wire.ProjectAction{ID: updated.ID, Action: "restored"})
		s.Signal(a.ID)
	}
	return updated, err
}

// RevertProject undoes a project's latest change still standing. The change stays in its history
// as undone, holding what it had changed the project to; restoring a deleted project leaves none.
func RevertProject(ctx context.Context, tx *sql.Tx, account, id int64) (wire.Project, error) {
	current, err := GetProject(ctx, tx, account, id)
	if err != nil {
		return wire.Project{}, err
	}
	var p wire.Project
	var raw []byte
	var version int64
	err = tx.QueryRowContext(ctx, `SELECT version,name,description,styles,avoid,enabled,options,local_taste,favoured
		FROM dream_project_versions WHERE project_id=? AND version>0 AND NOT undone ORDER BY version DESC LIMIT 1`, id).
		Scan(&version, &p.Name, &p.Brief.Description, &p.Brief.Styles, &p.Brief.Avoid, &p.Enabled, &raw, &p.LocalTaste, &p.Favoured)
	if err != nil {
		return wire.Project{}, err
	}
	if current.Archived {
		_, err = tx.ExecContext(ctx, "DELETE FROM dream_project_versions WHERE project_id=? AND version=?", id, version)
	} else {
		_, err = tx.ExecContext(ctx, `UPDATE dream_project_versions SET undone=1,name=?,description=?,styles=?,avoid=?,enabled=?,options=?,
			local_taste=?,favoured=? WHERE project_id=? AND version=?`, current.Name, current.Brief.Description, current.Brief.Styles,
			current.Brief.Avoid, current.Enabled, current.Input().Options(), current.LocalTaste, current.Favoured, id, version)
	}
	if err != nil {
		return wire.Project{}, err
	}
	_, err = tx.ExecContext(ctx, `UPDATE dream_projects SET name=?,description=?,styles=?,avoid=?,enabled=?,options=?,local_taste=?,favoured=?,
		archived=0,version=version+1 WHERE id=?`, p.Name, p.Brief.Description, p.Brief.Styles, p.Brief.Avoid, p.Enabled, string(raw), p.LocalTaste, p.Favoured, id)
	if err != nil {
		return wire.Project{}, err
	}
	if err := DropStale(ctx, tx, account); err != nil {
		return wire.Project{}, err
	}
	return GetProject(ctx, tx, account, id)
}

func (s *Service) ProjectChanges(ctx context.Context, a accounts.Account, in wire.Named) (wire.ProjectHistory, error) {
	changes := []wire.ProjectChange{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		current, err := GetProject(ctx, tx, a.ID, in.ID)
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
		left := current.Input()
		after := fields(left, current.Archived)
		undoable := true
		for rows.Next() {
			var c wire.ProjectChange
			var p wire.Project
			var raw []byte
			if err := rows.Scan(&c.Version, &c.By, &c.Why, &c.At, &c.Undone, &p.Name, &p.Brief.Description, &p.Brief.Styles, &p.Brief.Avoid,
				&p.Enabled, &raw, &p.LocalTaste, &p.Favoured); err != nil {
				return err
			}
			var o wire.Options
			if err := json.Unmarshal(raw, &o); err != nil {
				return err
			}
			p.Brief.LoRAs, p.Constraints, p.AnimationTheme, p.TryOff, p.Cast = o.LoRAs, o.Constraints, o.AnimationTheme, o.TryOff, o.Cast
			c.Before, c.Created, c.Fields = p.Input(), c.Version == 0, []string{}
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
	return wire.ProjectHistory{Changes: changes}, err
}

func fields(p wire.ProjectInput, archived bool) map[string]json.RawMessage {
	p.Version = 0
	raw, _ := json.Marshal(p)
	var out map[string]json.RawMessage
	_ = json.Unmarshal(raw, &out)
	out["archived"], _ = json.Marshal(archived)
	out["localTaste"], _ = json.Marshal(p.LocalTaste)
	out["tryOff"], _ = json.Marshal(p.TryOff)
	return out
}
