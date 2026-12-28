package dream

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// A new project's suggestion is compared by meaning with every project and with the suggestions
// waiting or declined: closeAlike or nearer is the same idea. Two projects mergeAlike or nearer
// have grown alike. examplesLeast clearly different pictures make a brief broad enough.
const (
	closeAlike    = .85
	mergeAlike    = .9
	examplesLeast = 5
	maxExamples   = 8
	maxExample    = 200
)

// broadly asks a new project's writer for the idea behind several things rather than one result's
// details, and the pictures that prove it.
const broadly = "Name the idea behind several of them rather than one result's details: a subject, mood, setting or look with room for many different pictures. List at least five clearly different pictures the brief holds; if it can't hold five, it is too narrow, so widen it or skip."

// newProject is the JSON shape a new project's writer replies in.
const newProject = `"name": "<two or three words>", "description": "<the idea, with room for many different pictures>", "styles": "<how they look>", "scope": "<one line: what stays fixed and what is open>", "examples": ["<at least five clearly different pictures the brief holds>"], "why": "<one short line>"`

// checkNewProject validates a writer's new-project draft so radiance.Write can retry incomplete
// or duplicate proposals before discarding them.
func checkNewProject(name, description, styles string, list, existing []string) string {
	draft := projectInput{Name: name, Brief: brief{Description: description, Styles: styles}, Enabled: true}
	if !draft.valid() {
		return `Provide a non-empty "name" and "description" within their limits, or skip.`
	}
	if slices.Contains(existing, strings.ToLower(draft.Name)) {
		return `That project name is already used; pick a distinct name and idea, or skip.`
	}
	if examples(list) == nil {
		return `List at least five clearly different pictures in "examples", or skip.`
	}
	return ""
}

// examples keeps the distinct pictures a writer listed, or none when fewer than examplesLeast.
func examples(list []string) []string {
	var out []string
	seen := map[string]bool{}
	for _, e := range list {
		e = radiance.Truncate(strings.Join(strings.Fields(e), " "), maxExample)
		if key := strings.ToLower(e); e != "" && !seen[key] && len(out) < maxExamples {
			seen[key] = true
			out = append(out, e)
		}
	}
	if len(out) < examplesLeast {
		return nil
	}
	return out
}

// embedTexts are unit embeddings of texts, nil without an embedding model or when it fails, as
// comparing by meaning is a refinement nothing waits on.
func (s *service) embedTexts(ctx context.Context, texts []string, background bool) [][]float64 {
	if s.Models.Embedding == "" || s.Radiance == nil || len(texts) == 0 {
		return nil
	}
	var vectors [][]float64
	embed := func(ctx context.Context) (err error) {
		vectors, err = s.Radiance.Embed(ctx, s.Models.Embedding, texts)
		return err
	}
	var err error
	if background && s.Background != nil {
		err = s.Background.Do(ctx, radiance.Embedding, s.Models.Embedding, embed)
	} else {
		ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		err = embed(ctx)
	}
	if err != nil || len(vectors) != len(texts) {
		return nil
	}
	for _, v := range vectors {
		var norm float64
		for _, x := range v {
			norm = math.Hypot(norm, x)
		}
		for i := range v {
			if norm > 0 {
				v[i] /= norm
			}
		}
	}
	return vectors
}

func alikeness(a, b []float64) float64 {
	if len(a) != len(b) {
		return 0
	}
	var dot float64
	for i := range a {
		dot += a[i] * b[i]
	}
	return dot
}

func ideaText(name, description string) string { return name + ": " + description }

// accountProjects are all the account's projects, archived ones too.
func accountProjects(ctx context.Context, tx *sql.Tx, account int64) ([]project, error) {
	rows, err := tx.QueryContext(ctx, "SELECT "+projectFields+projectCounts+" FROM dream_projects p WHERE p.account_id=? ORDER BY p.id", account)
	if err != nil {
		return nil, err
	}
	return store.Collect(rows, func(rows *sql.Rows) (project, error) { return scanProject(rows) })
}

// closest is the project most like an idea, archived ones too, but not skip; nil when none is
// closeAlike.
func (s *service) closest(ctx context.Context, account, skip int64, name, description string) (*project, error) {
	var projects []project
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		projects, err = accountProjects(ctx, tx, account)
		return err
	}); err != nil {
		return nil, err
	}
	texts := []string{ideaText(name, description)}
	for _, p := range projects {
		texts = append(texts, ideaText(p.Name, p.Brief.Description))
	}
	vectors := s.embedTexts(ctx, texts, false)
	if vectors == nil {
		return nil, nil
	}
	var best *project
	score := closeAlike
	for i := range projects {
		if v := alikeness(vectors[0], vectors[i+1]); projects[i].ID != skip && v >= score {
			best, score = &projects[i], v
		}
	}
	return best, nil
}

// overlaps keeps each new project's suggestion only while it is a new idea: one like a suggestion
// waiting or declined goes, one like an archived project suggests bringing it back and one like
// another project suggests widening that one. One naming what the account never wants goes too.
// Then two projects grown alike suggest a merge.
func (s *service) overlaps(ctx context.Context, a store.Account, drafted []proposal) ([]proposal, error) {
	steering, err := s.Taste.Steering(ctx, a.ID, "dream")
	if err != nil {
		return nil, err
	}
	drafted = slices.DeleteFunc(drafted, func(p proposal) bool {
		text := strings.Join([]string{p.Draft.Name, p.Draft.Brief.Description, p.Draft.Brief.Styles}, "\n")
		return p.Kind == "project" && slices.ContainsFunc(steering.Phrases(), func(never string) bool { return taste.Mentions(text, never) })
	})
	var projects []project
	var others []string
	err = s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if projects, err = accountProjects(ctx, tx, a.ID); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT title,coalesce(body->>'$.brief.description','') FROM dream_proposals
			WHERE account_id=? AND kind='project' AND status IN ('pending','dismissed') ORDER BY id DESC LIMIT ?`, a.ID, shownDeclined)
		if err != nil {
			return err
		}
		others, err = store.Collect(rows, func(rows *sql.Rows) (text string, err error) {
			var title, description string
			err = rows.Scan(&title, &description)
			return ideaText(title, description), err
		})
		return err
	})
	if err != nil {
		return nil, err
	}
	var texts []string
	for _, p := range projects {
		texts = append(texts, ideaText(p.Name, p.Brief.Description))
	}
	texts = append(texts, others...)
	for _, p := range drafted {
		if p.Kind == "project" {
			texts = append(texts, ideaText(p.Draft.Name, p.Draft.Brief.Description))
		}
	}
	vectors := s.embedTexts(ctx, texts, true)
	if vectors == nil {
		return drafted, nil
	}
	projectVectors, otherVectors, newVectors := vectors[:len(projects)], vectors[len(projects):len(projects)+len(others)], vectors[len(projects)+len(others):]
	var out []proposal
	var failed error
	n := 0
	for _, idea := range drafted {
		if idea.Kind != "project" {
			out = append(out, idea)
			continue
		}
		v := newVectors[n]
		n++
		if slices.ContainsFunc(otherVectors, func(o []float64) bool { return alikeness(v, o) >= closeAlike }) {
			continue
		}
		best, score := -1, closeAlike
		for i, pv := range projectVectors {
			if s := alikeness(v, pv); s >= score {
				best, score = i, s
			}
		}
		if best < 0 {
			out = append(out, idea)
			continue
		}
		p := projects[best]
		id := p.ID
		draft := p.input()
		draft.Version = p.Version
		if p.Archived {
			out = append(out, proposal{by: "dream", Kind: "restore", key: "restore:" + strconv.FormatInt(id, 10), Title: "Bring Back " + p.Name,
				Why: radiance.Truncate("Close to a new idea: "+idea.Why, 160), ProjectID: &id, Draft: draft, Evidence: idea.Evidence, Examples: idea.Examples})
			continue
		}
		reply, err := askDraft(ctx, s, a, prompts.Lines("A new idea for Dream is close to an existing project. Widen the project's description so it holds the new idea too, keeping the person's intent and voice; if it already holds it, reply {\"skip\":true}.",
			prompts.JSON(`{"description": "<the widened description>", "why": "<one short line>"}`), whySpelling, prompts.Data("the brief and idea below"))+
			"\n"+strings.Join(p.Brief.lines(), "\n")+"\nNew idea: "+ideaText(idea.Draft.Name, idea.Draft.Brief.Description),
			func(r *struct {
				Skip             bool
				Description, Why string
			}) string {
				if r.Skip {
					return ""
				}
				r.Description = strings.TrimSpace(r.Description)
				if r.Description == "" || len(r.Description) > maxDescription {
					return `Your reply had no usable "description".`
				}
				return ""
			})
		if errors.Is(err, radiance.ErrUnusable) || err == nil && reply.Skip {
			continue
		}
		if err != nil {
			failed = errors.Join(failed, err)
			continue
		}
		draft.Brief.Description = reply.Description
		out = append(out, proposal{by: "dream", Kind: "brief", key: "widen:" + strconv.FormatInt(id, 10) + ":" + strings.ToLower(idea.Draft.Name),
			Title: "Widen " + p.Name, Why: truncateWhy(reply.Why, "Close to a new idea: "+idea.Draft.Name), ProjectID: &id, Draft: draft,
			Evidence: idea.Evidence, Examples: idea.Examples})
	}
	merge, ok, err := s.merging(ctx, a, projects, projectVectors)
	if ok {
		out = append(out, merge)
	}
	return out, errors.Join(failed, err)
}

// merging suggests folding the most alike two projects that aren't archived into one, the older
// keeping its settings with a brief that holds both; none while no two are mergeAlike.
func (s *service) merging(ctx context.Context, a store.Account, projects []project, vectors [][]float64) (proposal, bool, error) {
	keep, fold, score := -1, -1, mergeAlike
	for i := range projects {
		for j := i + 1; j < len(projects); j++ {
			if v := alikeness(vectors[i], vectors[j]); !projects[i].Archived && !projects[j].Archived && v >= score {
				keep, fold, score = i, j, v
			}
		}
	}
	if keep < 0 {
		return proposal{}, false, nil
	}
	k, f := projects[keep], projects[fold]
	key := fmt.Sprintf("merge:%d:%d", k.ID, f.ID)
	var held bool
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM dream_proposals WHERE account_id=? AND key=?
			AND (status='pending' OR status='dismissed' AND decided_at>?))`, a.ID, key, time.Now().Add(-snooze).UnixMilli()).Scan(&held)
	}); err != nil || held {
		return proposal{}, false, err
	}
	reply, err := askDraft(ctx, s, a, prompts.Lines("Two Dream projects have grown alike. Write one project that holds both, keeping the person's intent and voice.",
		prompts.JSON(`{"name": "<two or three words>", "description": "<a brief that holds both>", "styles": "<how they look>", "why": "<one short line>"}`),
		whySpelling, prompts.Data("the two briefs below"))+
		"\nFirst:\n"+strings.Join(k.Brief.lines(), "\n")+"\nSecond:\n"+strings.Join(f.Brief.lines(), "\n"),
		func(r *struct{ Name, Description, Styles, Why string }) string {
			draft := k.input()
			draft.Name, draft.Brief.Description, draft.Brief.Styles = r.Name, r.Description, r.Styles
			if !draft.valid() {
				return `Provide a non-empty "name" and "description" within their limits.`
			}
			return ""
		})
	if errors.Is(err, radiance.ErrUnusable) {
		return proposal{}, false, nil
	}
	if err != nil {
		return proposal{}, false, err
	}
	draft := k.input()
	draft.Version = k.Version
	draft.Name, draft.Brief.Description, draft.Brief.Styles = reply.Name, reply.Description, reply.Styles
	draft.Cast.Characters = slices.Compact(slices.Sorted(slices.Values(slices.Concat(k.Cast.Characters, f.Cast.Characters))))
	draft.Brief.Avoid = strings.TrimPrefix(strings.Trim(k.Brief.Avoid+", "+f.Brief.Avoid, ", "), ", ")
	if !draft.valid() {
		return proposal{}, false, nil
	}
	keepID, foldID := k.ID, f.ID
	return proposal{by: "dream", Kind: "merge", key: key, Title: "Merge " + f.Name + " Into " + k.Name,
		Why: truncateWhy(reply.Why, "The two have grown alike"), ProjectID: &keepID, MergeID: &foldID, Draft: draft}, true, nil
}
