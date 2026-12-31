package proposals

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/wording"
)

// A new project's suggestion is compared by meaning with every project and with the suggestions
// waiting or declined: projects.CloseAlike or nearer is the same idea. Two projects mergeAlike or nearer
// have grown alike.
const mergeAlike = .9

// overlaps keeps each new project's suggestion only while it is a new idea: one like a suggestion
// waiting or declined goes, one like an archived project suggests bringing it back and one like
// another project suggests widening that one.
// Then two projects grown alike suggest a merge.
func (s *Service) overlaps(ctx context.Context, a accounts.Account, drafted []wire.Proposal) ([]wire.Proposal, error) {
	var known []wire.Project
	var others []string
	err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if known, err = projects.AccountProjects(ctx, tx, a.ID); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT title,coalesce(body->>'$.brief.description','') FROM dream_proposals
			WHERE account_id=? AND kind='project' AND status IN ('pending','dismissed') ORDER BY id DESC LIMIT ?`, a.ID, shownDeclined)
		if err != nil {
			return err
		}
		others, err = database.Collect(rows, func(rows *sql.Rows) (text string, err error) {
			var title, description string
			err = rows.Scan(&title, &description)
			return projects.IdeaText(title, description), err
		})
		return err
	})
	if err != nil {
		return nil, err
	}
	var texts []string
	for _, p := range known {
		texts = append(texts, projects.IdeaText(p.Name, p.Brief.Description))
	}
	texts = append(texts, others...)
	for _, p := range drafted {
		if p.Kind == "project" {
			texts = append(texts, projects.IdeaText(p.Draft.Name, p.Draft.Brief.Description))
		}
	}
	vectors := s.projects.EmbedTexts(ctx, texts, true)
	if vectors == nil {
		return drafted, nil
	}
	projectVectors, otherVectors, newVectors := vectors[:len(known)], vectors[len(known):len(known)+len(others)], vectors[len(known)+len(others):]
	var out []wire.Proposal
	var failed error
	n := 0
	for _, idea := range drafted {
		if idea.Kind != "project" {
			out = append(out, idea)
			continue
		}
		v := newVectors[n]
		n++
		if slices.ContainsFunc(otherVectors, func(o []float32) bool { return projects.Alikeness(v, o) >= projects.CloseAlike }) {
			continue
		}
		best, score := -1, projects.CloseAlike
		for i, pv := range projectVectors {
			if s := projects.Alikeness(v, pv); s >= score {
				best, score = i, s
			}
		}
		if best < 0 {
			out = append(out, idea)
			continue
		}
		p := known[best]
		id := p.ID
		draft := p.Input()
		draft.Version = p.Version
		if p.Archived {
			out = append(out, wire.Proposal{By: "dream", Kind: "restore", Key: "restore:" + strconv.FormatInt(id, 10), Title: "Bring Back " + p.Name,
				Why: wording.Truncate("Close to a new idea: "+idea.Why, 160), ProjectID: &id, Draft: draft, Evidence: idea.Evidence, Examples: idea.Examples})
			continue
		}
		by, err := s.briefs(ctx, a, p)
		if err != nil {
			failed = errors.Join(failed, err)
			continue
		}
		reply, err := by.Widen(ctx, p.Brief.Lines(), projects.IdeaText(idea.Draft.Name, idea.Draft.Brief.Description))
		if errors.Is(err, asking.ErrUnusable) || err == nil && reply.Skip {
			continue
		}
		if err != nil {
			failed = errors.Join(failed, err)
			continue
		}
		draft.Brief.Description = reply.Text
		out = append(out, wire.Proposal{By: "dream", Kind: "brief", Key: "widen:" + strconv.FormatInt(id, 10) + ":" + strings.ToLower(idea.Draft.Name),
			Title: "Widen " + p.Name, Why: truncateWhy(reply.Why, "Close to a new idea: "+idea.Draft.Name), ProjectID: &id, Draft: draft,
			Evidence: idea.Evidence, Examples: idea.Examples})
	}
	merge, ok, err := s.merging(ctx, a, known, projectVectors)
	if ok {
		out = append(out, merge)
	}
	return out, errors.Join(failed, err)
}

// merging suggests folding the most alike two projects that aren't archived into one, the older
// keeping its settings with a brief that holds both; none while no two are mergeAlike.
func (s *Service) merging(ctx context.Context, a accounts.Account, known []wire.Project, vectors [][]float32) (wire.Proposal, bool, error) {
	keep, fold, score := -1, -1, mergeAlike
	for i := range known {
		for j := i + 1; j < len(known); j++ {
			if v := projects.Alikeness(vectors[i], vectors[j]); !known[i].Archived && !known[j].Archived && v >= score {
				keep, fold, score = i, j, v
			}
		}
	}
	if keep < 0 {
		return wire.Proposal{}, false, nil
	}
	k, f := known[keep], known[fold]
	key := fmt.Sprintf("merge:%d:%d", k.ID, f.ID)
	var held bool
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM dream_proposals WHERE account_id=? AND key=?
			AND (status='pending' OR status='dismissed' AND decided_at>?))`, a.ID, key, time.Now().Add(-snooze).UnixMilli()).Scan(&held)
	}); err != nil || held {
		return wire.Proposal{}, false, err
	}
	by, err := s.briefs(ctx, a, k, f)
	if err != nil {
		return wire.Proposal{}, false, err
	}
	by.Valid = func(name, description, styles string) bool {
		draft := k.Input()
		draft.Name, draft.Brief.Description, draft.Brief.Styles = name, description, styles
		return draft.Valid()
	}
	reply, err := by.Merge(ctx, k.Brief.Lines(), f.Brief.Lines())
	if errors.Is(err, asking.ErrUnusable) {
		return wire.Proposal{}, false, nil
	}
	if err != nil {
		return wire.Proposal{}, false, err
	}
	draft := k.Input()
	draft.Version = k.Version
	draft.Name, draft.Brief.Description, draft.Brief.Styles = reply.Name, reply.Description, reply.Styles
	draft.Cast.Characters = slices.Compact(slices.Sorted(slices.Values(slices.Concat(k.Cast.Characters, f.Cast.Characters))))
	draft.Brief.Avoid = strings.TrimPrefix(strings.Trim(k.Brief.Avoid+", "+f.Brief.Avoid, ", "), ", ")
	if !draft.Valid() {
		return wire.Proposal{}, false, nil
	}
	keepID, foldID := k.ID, f.ID
	return wire.Proposal{By: "dream", Kind: "merge", Key: key, Title: "Merge " + f.Name + " Into " + k.Name,
		Why: truncateWhy(reply.Why, "The two have grown alike"), ProjectID: &keepID, MergeID: &foldID, Draft: draft}, true, nil
}
