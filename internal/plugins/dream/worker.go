package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

const (
	learning     = "learning"
	exploring    = "exploring"
	paused       = "paused"
	quotaReached = "quota_reached"
	offline      = "offline"
	failed       = "failed"
)

var errRetry = errors.New("retry Studio Dream when Radiance returns")

func (s *service) worker(ctx context.Context) {
	s.run(ctx, s.startup, s.step)
}

func (s *service) startup(ctx context.Context) error {
	return s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT a.account_id FROM dream_accounts a WHERE a.paused=0 OR EXISTS
			(SELECT 1 FROM dream_cards c WHERE c.account_id=a.account_id AND c.status='generating')`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				return err
			}
			s.signal(id)
		}
		return rows.Err()
	})
}

func (s *service) limited(ctx context.Context, id, version int64, message string) error {
	s.schedule(id, time.Now().UTC().Truncate(24*time.Hour).Add(24*time.Hour))
	return s.transition(ctx, id, version, quotaReached, message)
}

func (s *service) transition(ctx context.Context, id int64, version int64, status, message string) error {
	var changed bool
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		result, err := tx.ExecContext(ctx, `UPDATE dream_accounts SET status=?,error=? WHERE account_id=? AND version=?
			AND (status IS NOT ? OR error IS NOT ?)`, status, message, id, version, status, message)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		changed = n > 0
		return err
	})
	if changed {
		s.Publish(id, "state", map[string]string{"status": status, "error": message})
	}
	return err
}

func (s *service) reconcile(ctx context.Context, account int64) error {
	type change struct {
		ID     int64
		Status string
	}
	var changes []change
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `UPDATE dream_cards AS c
		  SET status=CASE WHEN EXISTS(SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		      WHERE d.card_id=c.id AND d.active=1 AND j.status!='done') THEN 'failed' ELSE 'ready' END,
		      error=coalesce((SELECT coalesce(nullif(j.error,''),'Dream generation was cancelled')
		      FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		      WHERE d.card_id=c.id AND d.active=1 AND j.status IN ('failed','cancelled') LIMIT 1),'')
		  WHERE c.account_id=? AND c.status='generating' AND NOT EXISTS (
		        SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		        WHERE d.card_id=c.id AND d.active=1 AND j.status IN ('queued','running','cancelling'))
		  RETURNING id,status`, account)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var c change
			if err := rows.Scan(&c.ID, &c.Status); err != nil {
				return err
			}
			changes = append(changes, c)
		}
		return rows.Err()
	})
	if err == nil {
		for _, c := range changes {
			s.Publish(account, "card", map[string]any{"id": c.ID, "status": c.Status})
		}
	}
	return err
}

func (s *service) step(ctx context.Context, id int64) error {
	if err := s.reconcile(ctx, id); err != nil {
		return err
	}
	a, err := s.Store.EnabledAccount(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var state accountState
	var pending card
	var ready, generating int
	var problem string
	var allowance quota
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		state, err = s.readState(ctx, tx, id)
		if err != nil {
			return err
		}
		if state.Paused || !a.Access.Features["dream"] {
			return nil
		}
		if err = tx.QueryRowContext(ctx, `SELECT coalesce(sum(status='ready'),0),coalesce(sum(status='generating'),0),
		    coalesce(max(CASE WHEN status='failed' THEN error END),'') FROM dream_cards WHERE account_id=?`, id).
			Scan(&ready, &generating, &problem); err != nil {
			return err
		}
		err = tx.QueryRowContext(ctx, `SELECT id,format,kind,prompt,reason,source_id,parent_card,project_id,provider
		    FROM dream_cards WHERE account_id=? AND status='pending' ORDER BY (parent_card IS NOT NULL) DESC,id LIMIT 1`, id).
			Scan(&pending.ID, &pending.Format, &pending.Kind, &pending.Prompt, &pending.Reason, &pending.SourceID, &pending.ParentCard, &pending.ProjectID, &pending.Provider)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		kind := state.Kind
		if pending.ID != 0 {
			kind = pending.Kind
		}
		allowance, err = s.allowance(ctx, tx, id, kind, time.Now())
		return err
	})
	if err != nil || state.Paused {
		return err
	}
	if !a.Access.Features["dream"] {
		return s.transition(ctx, id, state.Version, paused, "Dream access is disabled")
	}
	if problem != "" {
		return s.transition(ctx, id, state.Version, failed, problem)
	}
	if generating > 0 || state.Status == failed {
		return nil
	}
	format := state.Format
	if pending.ID != 0 {
		format = pending.Format
	}
	if allowance.available() < members(format) {
		return s.limited(ctx, id, state.Version, "Today’s Dream quota cannot fit another "+format+" card")
	}
	if ready >= bufferSize {
		if state.Status == quotaReached {
			return s.transition(ctx, id, state.Version, learning, "")
		}
		return nil
	}
	kind, provider := state.Kind, state.Provider
	if pending.ID != 0 {
		kind, provider = pending.Kind, pending.Provider
	}
	selected := slices.Clone(s.models(kind, provider))
	if provider == "cloud" {
		if !s.Enabled("cloud") || !a.Access.Features["cloudModels"] {
			return s.transition(ctx, id, state.Version, failed, "Cloud generation is not available to this account")
		}
	} else {
		models, err := s.Radiance.Catalogue(ctx, s.Store, a)
		if err != nil {
			return errors.Join(errRetry, s.transition(ctx, id, state.Version, offline, "Radiance’s model catalogue is unavailable"))
		}
		available := map[string]bool{}
		for _, model := range models {
			available[model.ID] = (kind == "image" && model.Capabilities.Image) || (kind == "video" && model.Capabilities.Video)
		}
		selected = slices.DeleteFunc(selected, func(name string) bool { return !available[name] })
	}
	if len(selected) == 0 {
		return s.transition(ctx, id, state.Version, failed, "No configured Dream model is available to this account")
	}
	if pending.ID == 0 {
		pending, err = s.propose(ctx, a.ID, state)
		if err != nil {
			return err
		}
	}
	jobs, err := makeJobs(pending, selected)
	if err != nil {
		return err
	}
	err = s.Queue.AdmitBatch(ctx, a, jobs, func(ctx context.Context, tx *sql.Tx, jobs []store.Job) error {
		stateNow, err := s.readState(ctx, tx, id)
		if err != nil {
			return err
		}
		if stateNow.Paused || stateNow.Version != state.Version {
			return errConflict
		}
		allowed, err := s.allowance(ctx, tx, id, pending.Kind, time.UnixMilli(jobs[0].CreatedAt))
		if err != nil {
			return err
		}
		if allowed.available() < len(jobs) {
			return errQuota
		}
		var actual int64
		err = tx.QueryRowContext(ctx, `UPDATE dream_cards SET status='generating',error='' WHERE id=? AND account_id=?
		    AND status='pending' AND (SELECT count(*) FROM dream_cards WHERE account_id=? AND status IN ('generating','ready')) < ?
		    RETURNING id`, pending.ID, id, id, bufferSize).Scan(&actual)
		if errors.Is(err, sql.ErrNoRows) {
			return errConflict
		}
		if err != nil {
			return err
		}
		for _, job := range jobs {
			if _, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", actual, job.ID); err != nil {
				return err
			}
		}
		return nil
	})
	if errors.Is(err, errQuota) || errors.Is(err, queue.ErrDailyLimit) {
		return s.limited(ctx, id, state.Version, err.Error())
	}
	if errors.Is(err, errConflict) {
		return nil
	}
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return s.transition(ctx, id, state.Version, failed, "Studio could not admit the Dream generation")
	}
	s.Publish(id, "card", map[string]any{"id": pending.ID, "status": "generating"})
	status := learning
	if strings.HasPrefix(pending.Reason, "Exploring") {
		status = exploring
	}
	return s.transition(ctx, id, state.Version, status, "")
}

var subjects = []string{
	"an observatory above a sea of clouds in blue twilight",
	"a ceramic market after rain, reflected in the cobblestones",
	"an abandoned railway reclaimed by yellow wildflowers",
	"an alpine lake beneath shifting ribbons of dawn light",
	"the silhouette of a lighthouse in wind-driven sea spray",
	"a sunlit courtyard of terracotta, climbing vines and patterned shadows",
	"a small boat drifting through bioluminescent coastal water",
	"a desert rock arch at dusk, under the first bright stars",
}

var framing = []string{
	"a wide composition with a clear foreground",
	"an off-centre subject and generous negative space",
	"a close composition with a tactile texture",
}
var lighting = []string{"soft diffused light", "a warm rim light", "cool reflected light", "long directional shadows"}

// rotation shares the deck between idea sources; repeat a source to weight it.
// A project turn without an enabled project falls to Taste, and a Taste turn
// without rated prompts explores.
var rotation = []string{"project", "taste", "explore"}

func (s *service) propose(ctx context.Context, account int64, state accountState) (card, error) {
	prompts, err := taste.Inspiration(ctx, s.Store, account, "dream")
	if err != nil {
		return card{}, err
	}
	c := card{Format: state.Format, Kind: state.Kind, Provider: state.Provider, CreatedAt: time.Now().UnixMilli()}
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		current, err := s.readState(ctx, tx, account)
		if err != nil {
			return err
		}
		if current.Paused || current.Version != state.Version {
			return errConflict
		}
		var count int
		if err = tx.QueryRowContext(ctx, `SELECT count(*) FROM dream_cards WHERE account_id=?`, account).Scan(&count); err != nil {
			return err
		}
		source := rotation[count%len(rotation)]
		var project project
		if source == "project" {
			if project, err = enabledProject(ctx, tx, account, count/len(rotation)); err != nil {
				return err
			}
		}
		if project.ID != 0 {
			c.ProjectID = &project.ID
			c.Prompt = project.Brief.Description
			if project.Brief.Styles != "" {
				c.Prompt += "\nStyle: " + project.Brief.Styles
			}
			if project.Brief.Avoid != "" {
				c.Prompt += "\nAvoid: " + project.Brief.Avoid
			}
			c.Reason = "Following the project brief for " + project.Name
		} else if len(prompts) > 0 && source != "explore" {
			c.Prompt = trimPrompt(prompts[count%len(prompts)]) + "\nTry " + framing[count%len(framing)] + "."
			c.Reason = "Learnt from your ratings"
		} else {
			var legacyCount int
			if err := tx.QueryRowContext(ctx, `SELECT min(count(*),100) FROM dream_legacy_history h,
				json_each(h.value,'$.recent') WHERE h.account_id=? AND h.kind='dream'`, account).Scan(&legacyCount); err != nil {
				return err
			}
			index := count + legacyCount
			subject := subjects[index%len(subjects)]
			frame := framing[(index/len(subjects))%len(framing)]
			light := lighting[(index/(len(subjects)*len(framing)))%len(lighting)]
			c.Prompt = "Create a scene of " + subject + " with " + frame + " and " + light + "."
			c.Reason = "Exploring " + subject
		}
		if c.Kind == "video" {
			c.Prompt += " Use natural motion and a deliberate camera move."
		}
		return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,project_id,provider)
			VALUES (?,?,?,'pending',?,?,?,?,?) RETURNING id`, account, c.Format, c.Kind, c.Prompt, c.Reason, c.CreatedAt, c.ProjectID, c.Provider).Scan(&c.ID)
	})
	return c, err
}

func makeJobs(c card, models []string) ([]store.Job, error) {
	jobs := make([]store.Job, 0, members(c.Format))
	start := rand.IntN(len(models))
	seed := rand.Uint32()
	kind := c.Kind
	if c.Provider == "cloud" {
		kind = "cloud." + kind
	}
	for i := range members(c.Format) {
		request, err := json.Marshal(map[string]any{"prompt": c.Prompt, "seed": uint64(seed) + uint64(i)})
		if err != nil {
			return nil, fmt.Errorf("encode Dream input: %w", err)
		}
		jobs = append(jobs, store.Job{Kind: kind, Model: models[(start+i)%len(models)], Request: request,
			ParentID: c.SourceID, StagedSet: "dream:" + strconv.FormatInt(c.ID, 10)})
	}
	return jobs, nil
}

func trimPrompt(prompt string) string {
	for i := range prompt {
		if i >= 3500 {
			return prompt[:i]
		}
	}
	return prompt
}
