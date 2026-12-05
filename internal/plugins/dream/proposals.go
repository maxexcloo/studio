package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// Proposal batches run at most every batchGap per account; Dream keeps at most pendingLimit
// proposals waiting, perProject per project, and makes at most dailyLimit a day.
const (
	batchGap     = 6 * time.Hour
	pendingLimit = 12
	perProject   = 2
	dailyLimit   = 8
	// A project with judgedLeast recent verdicts proposes a pause below keepLow or more turns from keepHigh.
	judgedLeast = 12
	keepLow     = .2
	keepHigh    = .6
	// issueLeast reports of one issue, or missLeast reviewed misses, in a project propose a brief edit.
	issueLeast = 3
	missLeast  = 3
	missScore  = 4
	// likesLeast liked results let Dream propose projects from their recurring themes.
	likesLeast = 6
)

// issues maps a report's wording to what a brief avoids for it, from legacy's quick issues.
var issues = []struct{ pattern, avoid string }{
	{"anatom", "distorted anatomy"}, {"artefact", "visual artefacts"}, {"artifact", "visual artefacts"},
	{"face", "distorted faces"}, {"hand", "malformed hands"}, {"text", "garbled text"},
	{"wrong subject", "drifting from the subject"},
}

// observeMark hears gallery marks: a reported result may make a proposal.
func (s *service) observeMark(account int64, value any) {
	if m, ok := value.(store.Media); ok && m.Review == "reported" {
		s.proposals.signal(account)
	}
}

func (s *service) proposalStep(ctx context.Context, account int64) error {
	var ran int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT coalesce((SELECT ran_at FROM dream_inbox_runs WHERE account_id=?),0)", account).Scan(&ran)
	})
	if err != nil {
		return err
	}
	if due := time.UnixMilli(ran).Add(batchGap); time.Now().Before(due) {
		s.proposals.schedule(account, due)
		return nil
	}
	a, err := s.Store.EnabledAccount(ctx, account)
	if errors.Is(err, sql.ErrNoRows) || err == nil && !a.Access.Features["dream"] {
		return nil
	}
	if err != nil {
		return err
	}
	var drafted []proposal
	if s.VisionModel != "" {
		if drafted, err = s.drafts(ctx, a); err != nil {
			// The text model's proposals wait for the next batch; the rule-based ones still run.
			drafted = nil
		}
	}
	var made []proposal
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_inbox_runs VALUES (?,?) ON CONFLICT(account_id) DO UPDATE SET ran_at=excluded.ran_at`,
			account, time.Now().UnixMilli()); err != nil {
			return err
		}
		candidates, err := ruleProposals(ctx, tx, account)
		if err != nil {
			return err
		}
		var pending, today int
		if err := tx.QueryRowContext(ctx, `SELECT count(CASE WHEN status='pending' THEN 1 END),count(CASE WHEN created_at>=? AND key!='' THEN 1 END)
			FROM dream_proposals WHERE account_id=?`, time.Now().UTC().Truncate(24*time.Hour).UnixMilli(), account).Scan(&pending, &today); err != nil {
			return err
		}
		for _, p := range append(candidates, drafted...) {
			if pending >= pendingLimit || today >= dailyLimit {
				break
			}
			if p.ProjectID != nil {
				var waiting int
				if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM dream_proposals WHERE account_id=? AND project_id=? AND status='pending'`,
					account, *p.ProjectID).Scan(&waiting); err != nil {
					return err
				}
				if waiting >= perProject {
					continue
				}
			}
			stored, added, err := addProposal(ctx, tx, account, p)
			if err != nil {
				return err
			}
			if added {
				made = append(made, stored)
				pending++
				today++
			}
		}
		return nil
	})
	for _, p := range made {
		s.Publish(account, "proposal", p)
	}
	return err
}

// ruleProposals are the proposals Dream makes from its own records: a project's pacing from its
// keep rate, and brief edits from recurring reported issues.
func ruleProposals(ctx context.Context, tx *sql.Tx, account int64) ([]proposal, error) {
	var out []proposal
	rows, err := tx.QueryContext(ctx, "SELECT "+projectFields+projectCounts+` FROM dream_projects p
		WHERE p.account_id=? AND p.enabled AND NOT p.archived ORDER BY p.id`, account)
	if err != nil {
		return nil, err
	}
	var projects []project
	for rows.Next() {
		p, err := scanProject(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		projects = append(projects, p)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, p := range projects {
		var kept, judged int
		if err := tx.QueryRowContext(ctx, `SELECT count(CASE WHEN choice IN ('keep','like') THEN 1 END),count(*) FROM (
			SELECT m.choice FROM dream_members m JOIN dream_cards c ON c.id=m.card_id
			WHERE c.account_id=? AND c.project_id=? AND m.choice!='' ORDER BY c.decided_at DESC LIMIT 80)`, account, p.ID).Scan(&kept, &judged); err != nil {
			return nil, err
		}
		id := p.ID
		why := fmt.Sprintf("You kept %d of its last %d results", kept, judged)
		if judged >= judgedLeast && float64(kept) < keepLow*float64(judged) {
			draft := p.input()
			draft.Enabled, draft.Version = false, p.Version
			out = append(out, proposal{Kind: "pacing", key: "pacing:pause:" + strconv.FormatInt(id, 10), Title: "Pause " + p.Name, Why: why, ProjectID: &id, Draft: draft})
		} else if judged >= judgedLeast && float64(kept) >= keepHigh*float64(judged) && p.Priority < 5 {
			draft := p.input()
			draft.Priority, draft.Version = p.Priority+1, p.Version
			out = append(out, proposal{Kind: "pacing", key: "pacing:favour:" + strconv.FormatInt(id, 10), Title: "More turns for " + p.Name, Why: why, ProjectID: &id, Draft: draft})
		}
		reports, err := tx.QueryContext(ctx, `SELECT x.id,lower(x.review_note) FROM dream_members m JOIN dream_cards c ON c.id=m.card_id
			JOIN media x ON x.id=m.media_id WHERE c.account_id=?1 AND x.account_id=?1 AND c.project_id=?2 AND x.review='reported'
			AND x.deleted_at IS NULL AND c.created_at>?3 ORDER BY x.id DESC LIMIT 100`, account, p.ID, time.Now().Add(-snooze).UnixMilli())
		if err != nil {
			return nil, err
		}
		found := map[string][]int64{}
		for reports.Next() {
			var media int64
			var note string
			if err := reports.Scan(&media, &note); err != nil {
				reports.Close()
				return nil, err
			}
			for _, issue := range issues {
				if strings.Contains(note, issue.pattern) && !slices.Contains(found[issue.avoid], media) {
					found[issue.avoid] = append(found[issue.avoid], media)
				}
			}
		}
		reports.Close()
		if err := reports.Err(); err != nil {
			return nil, err
		}
		for _, issue := range issues {
			evidence := found[issue.avoid]
			if len(evidence) < issueLeast || strings.Contains(strings.ToLower(p.Brief.Avoid), issue.avoid) {
				continue
			}
			draft := p.input()
			draft.Version = p.Version
			draft.Brief.Avoid = strings.TrimPrefix(draft.Brief.Avoid+", "+issue.avoid, ", ")
			out = append(out, proposal{Kind: "brief", key: "issue:" + strconv.FormatInt(id, 10) + ":" + issue.avoid,
				Title: "Avoid " + issue.avoid + " in " + p.Name, Why: fmt.Sprintf("You reported %s in %d of its results", issue.avoid, len(evidence)),
				ProjectID: &id, Draft: draft, Evidence: evidence})
			found[issue.avoid] = nil
		}
	}
	return out, nil
}

var jsonObject = regexp.MustCompile(`(?s)\{.*\}`)

func parseObject(text string, target any) error {
	return json.Unmarshal([]byte(jsonObject.FindString(text)), target)
}

// drafts are the proposals the account's text model writes: brief edits for projects whose
// reviewed results keep missing, and new projects from themes recurring in liked results.
func (s *service) drafts(ctx context.Context, a store.Account) ([]proposal, error) {
	type miss struct {
		project project
		notes   []string
		ids     []int64
	}
	var misses []miss
	var liked []struct {
		id     int64
		prompt string
	}
	var names []string
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+projectFields+projectCounts+` FROM dream_projects p
			WHERE p.account_id=? AND NOT p.archived ORDER BY p.id`, a.ID)
		if err != nil {
			return err
		}
		var projects []project
		for rows.Next() {
			p, err := scanProject(rows)
			if err != nil {
				rows.Close()
				return err
			}
			projects = append(projects, p)
			names = append(names, strings.ToLower(p.Name))
		}
		rows.Close()
		for _, p := range projects {
			if !p.Enabled {
				continue
			}
			m := miss{project: p}
			notes, err := tx.QueryContext(ctx, `SELECT m.media_id,m.review_note FROM dream_members m JOIN dream_cards c ON c.id=m.card_id
				WHERE c.account_id=? AND c.project_id=? AND m.review_score<=? ORDER BY c.id DESC LIMIT 12`, a.ID, p.ID, missScore)
			if err != nil {
				return err
			}
			for notes.Next() {
				var id int64
				var note string
				if err := notes.Scan(&id, &note); err != nil {
					notes.Close()
					return err
				}
				m.ids, m.notes = append(m.ids, id), append(m.notes, note)
			}
			notes.Close()
			if len(m.ids) >= missLeast {
				misses = append(misses, m)
			}
		}
		likes, err := tx.QueryContext(ctx, `SELECT id,prompt FROM media WHERE account_id=? AND verdict='like' AND deleted_at IS NULL
			AND prompt!='' ORDER BY id DESC LIMIT 40`, a.ID)
		if err != nil {
			return err
		}
		defer likes.Close()
		for likes.Next() {
			var item struct {
				id     int64
				prompt string
			}
			if err := likes.Scan(&item.id, &item.prompt); err != nil {
				return err
			}
			liked = append(liked, item)
		}
		return likes.Err()
	})
	if err != nil {
		return nil, err
	}
	var out []proposal
	for _, m := range misses {
		var reply struct{ Field, Text, Why string }
		instruction := "A Dream project's results keep missing its brief. Rewrite one field of the brief so future results match it better. " +
			"Reply with JSON only: {\"field\":\"description|styles|avoid\",\"text\":\"the whole new field\",\"why\":\"one short line\"}. Use American English." +
			"\nBrief: " + m.project.Brief.Description + "\nStyle: " + m.project.Brief.Styles + "\nAvoid: " + m.project.Brief.Avoid +
			"\nWhy the results missed:\n- " + strings.Join(m.notes, "\n- ")
		text, err := s.chat(ctx, instruction)
		if err != nil {
			return out, err
		}
		if parseObject(text, &reply) != nil || reply.Text == "" || len(reply.Text) > 2048 {
			continue
		}
		draft := m.project.input()
		draft.Version = m.project.Version
		switch reply.Field {
		case "description":
			draft.Brief.Description = reply.Text
		case "styles":
			draft.Brief.Styles = reply.Text
		case "avoid":
			draft.Brief.Avoid = reply.Text
		default:
			continue
		}
		id := m.project.ID
		out = append(out, proposal{Kind: "brief", key: "brief:" + strconv.FormatInt(id, 10) + ":" + reply.Field,
			Title: "Edit the brief of " + m.project.Name, Why: truncateWhy(reply.Why, fmt.Sprintf("%d results missed the brief", len(m.ids))),
			ProjectID: &id, Draft: draft, Evidence: m.ids})
	}
	if len(liked) < likesLeast {
		return out, nil
	}
	var list strings.Builder
	for i, item := range liked {
		fmt.Fprintf(&list, "%d. %s\n", i+1, strings.ReplaceAll(trimPrompt(item.prompt), "\n", " "))
	}
	var reply struct {
		Projects []struct {
			Name, Description, Styles, Why string
			Results                        []int
		}
	}
	instruction := "These are prompts of images a person liked, numbered. Find at most two themes that recur in at least three of them and are not already projects (" +
		strings.Join(names, ", ") + "). Reply with JSON only: {\"projects\":[{\"name\":\"two or three words\",\"description\":\"a brief for new images\"," +
		"\"styles\":\"how they look\",\"why\":\"one short line\",\"results\":[numbers]}]}. Use American English.\n" + list.String()
	text, err := s.chat(ctx, instruction)
	if err != nil {
		return out, err
	}
	if parseObject(text, &reply) != nil {
		return out, nil
	}
	for _, idea := range reply.Projects {
		var evidence []int64
		for _, n := range idea.Results {
			if n >= 1 && n <= len(liked) && !slices.Contains(evidence, liked[n-1].id) {
				evidence = append(evidence, liked[n-1].id)
			}
		}
		draft := projectInput{Name: idea.Name, Brief: brief{Description: idea.Description, Styles: idea.Styles}, Enabled: true}
		if len(evidence) < 3 || !draft.valid() || slices.Contains(names, strings.ToLower(draft.Name)) {
			continue
		}
		out = append(out, proposal{Kind: "project", key: "project:" + strings.ToLower(draft.Name), Title: draft.Name,
			Why: truncateWhy(idea.Why, fmt.Sprintf("A theme in %d images you liked", len(evidence))), Draft: draft, Evidence: evidence})
	}
	return out, nil
}

func truncateWhy(text, fallback string) string {
	text = strings.TrimSpace(text)
	if text == "" {
		return fallback
	}
	return truncate(text, 160)
}

func truncate(text string, length int) string {
	for i := range text {
		if length == 0 {
			return text[:i]
		}
		length--
	}
	return text
}

func (s *service) chat(ctx context.Context, instruction string) (string, error) {
	reply, err := s.Radiance.Chat(ctx, s.VisionModel, []radiance.ChatMessage{{Role: "user", Content: instruction}}, nil, nil)
	return reply.Content, err
}

// reviewStartup queues accounts whose project results still wait for a review.
func (s *service) reviewStartup(ctx context.Context) error {
	return s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT DISTINCT c.account_id FROM dream_cards c WHERE c.project_id IS NOT NULL
			AND c.status IN ('ready','decided') AND c.kind='image' AND EXISTS(SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
			JOIN json_each(j.result_ids) r WHERE d.card_id=c.id AND d.active AND NOT EXISTS(SELECT 1 FROM dream_members m
				WHERE m.card_id=c.id AND m.media_id=r.value AND m.review_score IS NOT NULL))`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				return err
			}
			s.reviews.signal(id)
		}
		return rows.Err()
	})
}

// reviewStep scores the account's next unreviewed project image against its brief, as legacy's
// self-review did, then queues the next.
func (s *service) reviewStep(ctx context.Context, account int64) error {
	var item store.Media
	var cardID int64
	var b brief
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var mediaID int64
		err := tx.QueryRowContext(ctx, `SELECT c.id,r.value,p.description,p.styles,p.avoid FROM dream_cards c
			JOIN dream_projects p ON p.id=c.project_id JOIN dream_jobs d ON d.card_id=c.id AND d.active
			JOIN jobs j ON j.id=d.job_id JOIN json_each(j.result_ids) r JOIN media x ON x.id=r.value AND x.deleted_at IS NULL
			WHERE c.account_id=? AND c.status IN ('ready','decided') AND c.kind='image' AND NOT EXISTS(SELECT 1 FROM dream_members m
				WHERE m.card_id=c.id AND m.media_id=r.value AND m.review_score IS NOT NULL)
			ORDER BY c.id DESC LIMIT 1`, account).Scan(&cardID, &mediaID, &b.Description, &b.Styles, &b.Avoid)
		if err != nil {
			return err
		}
		item, err = s.Store.Media(ctx, account, mediaID)
		return err
	})
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	image, err := s.Media.ThumbnailURL(item, 1<<20)
	if err != nil {
		return err
	}
	text, err := s.Radiance.Vision(ctx, s.VisionModel, "Score how well this image meets the brief from 1 (misses it) to 10 (meets it). "+
		"Reply with JSON only: {\"score\":7,\"note\":\"one short line on what misses or works\"}.\nBrief: "+b.Description+
		"\nStyle: "+b.Styles+"\nAvoid: "+b.Avoid, []string{image})
	if err != nil {
		return errors.Join(errRetry, err)
	}
	var reply struct {
		Score int
		Note  string
	}
	if parseObject(text, &reply) != nil || reply.Score < 1 || reply.Score > 10 {
		reply.Score, reply.Note = 5, "Dream could not read the review"
	}
	score, note := reply.Score, truncate(strings.TrimSpace(reply.Note), 300)
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO dream_members(card_id,media_id,review_score,review_note) VALUES (?,?,?,?)
			ON CONFLICT(card_id,media_id) DO UPDATE SET review_score=excluded.review_score,review_note=excluded.review_note`,
			cardID, item.ID, score, note)
		return err
	})
	if err != nil {
		return err
	}
	s.Publish(account, "card", map[string]any{"id": cardID, "reviewed": item.ID, "reviewScore": score})
	if score <= missScore {
		s.proposals.signal(account)
	}
	s.reviews.signal(account)
	return nil
}
