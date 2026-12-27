package dream

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

// Proposal batches run at most every batchGap per account; Dream keeps at most pendingLimit
// proposals waiting, perProject per project, and makes at most dailyLimit a day.
const (
	batchGap     = 6 * time.Hour
	pendingLimit = 6
	perProject   = 1
	dailyLimit   = 4
	// A project with judgedLeast recent likes and passes (accepts count for neither) proposes a pause below likeLow or more turns from likeHigh.
	judgedLeast = 12
	likeLow     = .2
	likeHigh    = .6
	// issueLeast reports of one issue, or missLeast misses among the latest 12 reviewed results, propose a brief edit.
	issueLeast = 3
	missLeast  = 4
	missScore  = 4
	// likesLeast liked results let Dream propose a project from a clear recurring theme, and
	// chatLeast liked in one chat a project that carries the chat on.
	likesLeast = 8
	chatLeast  = 4
	// keptLeast of a project's results liked within the snooze propose a brief edit towards them.
	keptLeast = 6
	// shownDeclined is how many declined or waiting suggestions the writer is told to keep clear of.
	shownDeclined = 20
	// A project's latest sameWindow results converge when their pairs look more alike than the
	// sameWindow before them by sameRise of those pairs' spread (standard deviations), so the
	// measure holds whatever embedding model made the vectors. Each window counts from sameRead
	// results; sameShown are the evidence, the recent results most often closer than sameTop of
	// the earlier pairs.
	sameWindow = 40
	sameRise   = 1.5
	sameRead   = 10
	sameShown  = 4
	sameTop    = .9
)

// variety is the line a Vary proposal adds to a brief's description.
const variety = "vary the setting, pose, framing and lighting from one result to the next"

// issues maps a report's wording to what a brief avoids for it.
var issues = []struct{ pattern, avoid string }{
	{"anatom", "distorted anatomy"}, {"artefact", "visual artifacts"}, {"artifact", "visual artifacts"},
	{"face", "distorted faces"}, {"hand", "malformed hands"}, {"pose", "people placed as no real body could be"}, {"text", "garbled text"},
	{"wrong subject", "drifting from the subject"},
}

// observeMark hears gallery marks: a reported result may make a proposal.
func (s *service) observeMark(account int64, value any) {
	if m, ok := value.(store.Media); ok && m.Issue != "" {
		s.proposals.signal(account)
	}
}

// proposalStartup re-arms the batches deferred before a restart.
func (s *service) proposalStartup(ctx context.Context) error {
	return s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT account_id,due_at FROM dream_inbox_runs WHERE due_at IS NOT NULL")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id, due int64
			if err := rows.Scan(&id, &due); err != nil {
				return err
			}
			s.proposals.schedule(id, time.UnixMilli(due))
		}
		return rows.Err()
	})
}

func (s *service) proposalStep(ctx context.Context, account int64) error {
	if _, busy := s.batching.LoadOrStore(account, struct{}{}); busy {
		// Suggest Now is running this account's batch; retrying finds it fresh and defers.
		return errRetry
	}
	defer s.batching.Delete(account)
	var ran int64
	var used bool
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT coalesce((SELECT ran_at FROM dream_inbox_runs WHERE account_id=?1),0),
			EXISTS(SELECT 1 FROM dream_accounts WHERE account_id=?1) OR EXISTS(SELECT 1 FROM dream_cards WHERE account_id=?1)`, account).Scan(&ran, &used)
	})
	// An account that never used Dream gets no suggestions it didn't ask for.
	if err != nil || !used {
		return err
	}
	if due := time.UnixMilli(ran).Add(batchGap); time.Now().Before(due) {
		// The due time is kept so a restart re-arms the deferred batch.
		err := s.Store.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, "UPDATE dream_inbox_runs SET due_at=? WHERE account_id=?", due.UnixMilli(), account)
			return err
		})
		s.proposals.schedule(account, due)
		return err
	}
	a, err := s.Store.EnabledAccount(ctx, account)
	if errors.Is(err, sql.ErrNoRows) || err == nil && !a.Access.Features["dream"] {
		return nil
	}
	if err != nil {
		return err
	}
	_, err = s.proposeBatch(ctx, a)
	return err
}

// suggest runs the account's proposal batch now, as Suggest Now does, within the Inbox's limits,
// and answers the proposals it made.
func (s *service) suggest(ctx context.Context, a store.Account, _ plugin.None) (proposalList, error) {
	if _, busy := s.batching.LoadOrStore(a.ID, struct{}{}); busy {
		return proposalList{}, plugin.Refuse(http.StatusConflict, "Dream is already making suggestions")
	}
	defer s.batching.Delete(a.ID)
	var pending, today int
	err := s.Store.Write(ctx, func(tx *sql.Tx) (err error) {
		if err = dropStale(ctx, tx, a.ID); err == nil {
			pending, today, err = proposalCounts(ctx, tx, a.ID)
		}
		return err
	})
	if err != nil {
		return proposalList{}, err
	}
	if pending >= pendingLimit {
		return proposalList{}, plugin.Refuse(http.StatusConflict, fmt.Sprintf("The Inbox already holds %d proposals; accept or dismiss some first", pendingLimit))
	}
	if today >= dailyLimit {
		return proposalList{}, plugin.Refuse(http.StatusTooManyRequests, fmt.Sprintf("Dream made its %d suggestions for today", dailyLimit))
	}
	made, err := s.proposeBatch(ctx, a)
	return proposalList{made}, err
}

// proposalCounts answers the account's pending proposals and those Dream made today.
func proposalCounts(ctx context.Context, tx *sql.Tx, account int64) (pending, today int, err error) {
	err = tx.QueryRowContext(ctx, `SELECT count(CASE WHEN status='pending' THEN 1 END),count(CASE WHEN created_at>=? AND key!='' THEN 1 END)
		FROM dream_proposals WHERE account_id=?`, time.Now().UTC().Truncate(24*time.Hour).UnixMilli(), account).Scan(&pending, &today)
	return pending, today, err
}

// proposeBatch adds the proposals Dream finds that aren't snoozed or waiting, within the Inbox's
// limits, and publishes each. Callers hold the account in batching.
func (s *service) proposeBatch(ctx context.Context, a store.Account) ([]proposal, error) {
	drafted, err := s.drafts(ctx, a)
	if err != nil {
		// The assistant model's proposals wait for the next batch; the rule-based ones still run.
		drafted = nil
	}
	made := []proposal{}
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_inbox_runs(account_id,ran_at) VALUES (?,?)
			ON CONFLICT(account_id) DO UPDATE SET ran_at=excluded.ran_at,due_at=NULL`,
			a.ID, time.Now().UnixMilli()); err != nil {
			return err
		}
		candidates, err := ruleProposals(ctx, tx, a.ID)
		if err != nil {
			return err
		}
		if err := dropStale(ctx, tx, a.ID); err != nil {
			return err
		}
		pending, today, err := proposalCounts(ctx, tx, a.ID)
		if err != nil {
			return err
		}
		for _, p := range append(candidates, drafted...) {
			if pending >= pendingLimit || today >= dailyLimit {
				break
			}
			if p.ProjectID != nil {
				var waiting int
				if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM dream_proposals WHERE account_id=? AND project_id=? AND status='pending'`,
					a.ID, *p.ProjectID).Scan(&waiting); err != nil {
					return err
				}
				if waiting >= perProject {
					continue
				}
			}
			stored, added, err := addProposal(ctx, tx, a.ID, p)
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
	if err != nil {
		return nil, err
	}
	for _, p := range made {
		proposalChanged.Publish(s.Publish, a.ID, proposalChange{ID: p.ID, Status: p.Status})
	}
	return made, nil
}

// ruleProposals are the proposals Dream makes from its own records: a project's pacing from its
// like rate and how alike its results look, and brief edits from recurring reported issues.
func ruleProposals(ctx context.Context, tx *sql.Tx, account int64) ([]proposal, error) {
	var out []proposal
	rows, err := tx.QueryContext(ctx, "SELECT "+projectFields+projectCounts+` FROM dream_projects p
		WHERE p.account_id=? AND p.enabled AND NOT p.archived ORDER BY p.id`, account)
	if err != nil {
		return nil, err
	}
	projects, err := store.Collect(rows, func(rows *sql.Rows) (project, error) { return scanProject(rows) })
	if err != nil {
		return nil, err
	}
	for _, p := range projects {
		var liked, judged int
		if err := tx.QueryRowContext(ctx, `SELECT count(CASE WHEN choice='like' THEN 1 END),count(*) FROM (
			SELECT m.choice FROM dream_members m JOIN dream_cards c ON c.id=m.card_id
			WHERE c.account_id=? AND c.project_id=? AND m.choice IN ('like','pass') AND c.decided_by='you' ORDER BY c.decided_at DESC LIMIT 80)`, account, p.ID).Scan(&liked, &judged); err != nil {
			return nil, err
		}
		id := p.ID
		why := fmt.Sprintf("You liked %d and discarded %d of its last results", liked, judged-liked)
		// The latest results they judged, as the suggestion's evidence.
		judgedLately := func() ([]int64, error) {
			rows, err := tx.QueryContext(ctx, `SELECT m.media_id FROM dream_members m JOIN dream_cards c ON c.id=m.card_id
				JOIN media x ON x.id=m.media_id AND x.deleted_at IS NULL
				WHERE c.account_id=? AND c.project_id=? AND m.choice!='' AND c.decided_by='you' ORDER BY c.decided_at DESC LIMIT 6`, account, id)
			if err != nil {
				return nil, err
			}
			return store.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
		}
		if judged >= judgedLeast && float64(liked) < likeLow*float64(judged) {
			draft := p.input()
			draft.Enabled, draft.Version = false, p.Version
			evidence, err := judgedLately()
			if err != nil {
				return nil, err
			}
			out = append(out, proposal{by: "dream", Kind: "pacing", key: "pacing:pause:" + strconv.FormatInt(id, 10), Title: "Disable " + p.Name, Why: why, ProjectID: &id, Draft: draft, Evidence: evidence})
		} else if judged >= judgedLeast && float64(liked) >= likeHigh*float64(judged) && !p.Favoured {
			draft := p.input()
			draft.Favoured, draft.Version = true, p.Version
			evidence, err := judgedLately()
			if err != nil {
				return nil, err
			}
			out = append(out, proposal{by: "dream", Kind: "pacing", key: "pacing:favour:" + strconv.FormatInt(id, 10), Title: "Higher Priority for " + p.Name, Why: why, ProjectID: &id, Draft: draft, Evidence: evidence})
		}
		if !strings.Contains(strings.ToLower(p.Brief.Description), variety) {
			alike, err := converging(ctx, tx, account, p.ID)
			if err != nil {
				return nil, err
			}
			if len(alike) > 0 {
				draft := p.input()
				draft.Version = p.Version
				draft.Brief.Description = strings.TrimSpace(p.Brief.Description + "\n" + variety)
				if len(draft.Brief.Description) > maxDescription {
					draft.Brief.Description = strings.ToValidUTF8(draft.Brief.Description[:maxDescription], "")
				}
				out = append(out, proposal{by: "dream", Kind: "pacing", key: "pacing:vary:" + strconv.FormatInt(id, 10), Title: "Vary " + p.Name,
					Why: "Its recent results look alike", ProjectID: &id, Draft: draft, Evidence: alike})
			}
		}
		reports, err := tx.QueryContext(ctx, `SELECT x.id,lower(x.issue) FROM dream_members m JOIN dream_cards c ON c.id=m.card_id
			JOIN media x ON x.id=m.media_id WHERE c.account_id=?1 AND x.account_id=?1 AND c.project_id=?2 AND x.issue<>''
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
			if len(draft.Brief.Avoid) > 2048 {
				continue
			}
			out = append(out, proposal{by: "dream", Kind: "brief", key: "issue:" + strconv.FormatInt(id, 10) + ":" + issue.avoid,
				Title: "Avoid " + issue.avoid + " in " + p.Name, Why: fmt.Sprintf("You reported %s in %d of its results", issue.avoid, len(evidence)),
				ProjectID: &id, Draft: draft, Evidence: evidence})
			found[issue.avoid] = nil
		}
	}
	return out, nil
}

// converging answers the most repeated of a project's latest results when they look more alike
// than those before them, and nothing otherwise.
func converging(ctx context.Context, tx *sql.Tx, account, project int64) ([]int64, error) {
	return alike(ctx, tx, `SELECT DISTINCT x.id,v.vector FROM dream_members m JOIN dream_cards c ON c.id=m.card_id
		JOIN media x ON x.id=m.media_id JOIN media_vectors v ON v.media_id=x.id WHERE c.account_id=?1 AND x.account_id=?1
		AND c.project_id=?2 AND x.kind='image' AND x.deleted_at IS NULL ORDER BY x.id DESC LIMIT ?3`, account, project, 2*sameWindow)
}

// alike answers the most repeated of the latest images a query lists, newest first with their
// vectors, when they look more alike than those before them, and nothing otherwise.
func alike(ctx context.Context, tx *sql.Tx, query string, args ...any) ([]int64, error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []int64
	vectors := map[int64][]float32{}
	for rows.Next() {
		var id int64
		var raw []byte
		if err := rows.Scan(&id, &raw); err != nil {
			return nil, err
		}
		ids, vectors[id] = append(ids, id), store.DecodeVector(raw)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	recent, earlier := ids[:min(len(ids), sameWindow)], ids[min(len(ids), sameWindow):]
	if len(recent) < sameRead || len(earlier) < sameRead {
		return nil, nil
	}
	before := pairScores(earlier, vectors)
	mean, spread := meanAndSpread(before)
	if now, _ := meanAndSpread(pairScores(recent, vectors)); now < mean+sameRise*spread || now <= mean {
		return nil, nil
	}
	slices.Sort(before)
	cut := before[int(sameTop*float64(len(before)-1))]
	partners := map[int64]int{}
	for i, a := range recent {
		for _, b := range recent[i+1:] {
			if score, ok := likeness([]int64{a, b}, vectors); ok && score >= cut {
				partners[a]++
				partners[b]++
			}
		}
	}
	most := slices.Collect(maps.Keys(partners))
	slices.SortFunc(most, func(a, b int64) int { return cmp.Or(partners[b]-partners[a], cmp.Compare(b, a)) })
	return most[:min(len(most), sameShown)], nil
}

// pairScores is how alike each pair of the results looks.
func pairScores(ids []int64, vectors map[int64][]float32) []float64 {
	var scores []float64
	for i, a := range ids {
		for _, b := range ids[i+1:] {
			if score, ok := likeness([]int64{a, b}, vectors); ok {
				scores = append(scores, score)
			}
		}
	}
	return scores
}

func meanAndSpread(values []float64) (float64, float64) {
	if len(values) == 0 {
		return 0, 0
	}
	var sum, squares float64
	for _, v := range values {
		sum += v
	}
	mean := sum / float64(len(values))
	for _, v := range values {
		squares += (v - mean) * (v - mean)
	}
	return mean, math.Sqrt(squares / float64(len(values)))
}

// drafts are the proposals the account's text model writes: brief edits for projects whose
// reviewed results keep missing, and new projects from themes recurring in liked results.
func (s *service) drafts(ctx context.Context, a store.Account) ([]proposal, error) {
	// A brief edit to ask for: from results that missed the brief, or from those kept.
	type miss struct {
		project project
		notes   []string
		ids     []int64
		kept    bool
	}
	var misses []miss
	var chat struct {
		id, title, instructions string
		ids                     []int64
		prompts                 []string
	}
	type likedPrompt struct {
		id     int64
		prompt string
	}
	var liked []likedPrompt
	var names []string
	// What they declined lately, with any reason given, and the new projects still waiting: the
	// declined brief edits by project, and the new projects by name.
	declined, taken := map[int64][]string{}, []string{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		past, err := tx.QueryContext(ctx, `SELECT kind,coalesce(project_id,0),title,why,reason FROM dream_proposals
			WHERE account_id=? AND (kind='project' AND status IN ('pending','dismissed') OR kind='brief' AND status='dismissed')
			ORDER BY id DESC LIMIT ?`, a.ID, shownDeclined)
		if err != nil {
			return err
		}
		for past.Next() {
			var kind, title, why, reason string
			var project int64
			if err := past.Scan(&kind, &project, &title, &why, &reason); err != nil {
				past.Close()
				return err
			}
			if reason != "" {
				reason = " (declined: " + reason + ")"
			}
			if kind == "project" {
				taken = append(taken, title+reason)
			} else {
				declined[project] = append(declined[project], why+reason)
			}
		}
		if err := errors.Join(past.Err(), past.Close()); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, "SELECT "+projectFields+projectCounts+` FROM dream_projects p
			WHERE p.account_id=? ORDER BY p.id`, a.ID)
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
			// An archived project is a theme they have had, so it isn't suggested as new.
			names = append(names, strings.ToLower(p.Name))
			if !p.Archived {
				projects = append(projects, p)
			}
		}
		if err := errors.Join(rows.Err(), rows.Close()); err != nil {
			return err
		}
		for _, p := range projects {
			if !p.Enabled {
				continue
			}
			m := miss{project: p}
			notes, err := tx.QueryContext(ctx, `SELECT media_id,ai_note FROM (
				SELECT m.media_id,m.ai_note,m.ai_score FROM dream_members m JOIN dream_cards c ON c.id=m.card_id
				WHERE c.account_id=? AND c.project_id=? AND m.ai_score IS NOT NULL ORDER BY c.id DESC LIMIT 12
			) WHERE ai_score<=?`, a.ID, p.ID, missScore)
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
			if err := errors.Join(notes.Err(), notes.Close()); err != nil {
				return err
			}
			if len(m.ids) >= missLeast {
				misses = append(misses, m)
			}
			kept := miss{project: p, kept: true}
			if kept.ids, kept.notes, err = pairs(ctx, tx, `SELECT x.id,x.prompt FROM dream_members m JOIN dream_cards c ON c.id=m.card_id
				JOIN media x ON x.id=m.media_id AND x.deleted_at IS NULL AND x.prompt<>'' AND NOT refused(x.prompt)
				WHERE c.account_id=? AND c.project_id=? AND m.choice='like' AND c.decided_by='you' AND c.decided_at>?
				ORDER BY c.decided_at DESC LIMIT 12`, a.ID, p.ID, time.Now().Add(-snooze).UnixMilli()); err != nil {
				return err
			}
			if len(kept.ids) >= keptLeast {
				misses = append(misses, kept)
			}
		}
		if s.Enabled("chat") {
			// The chat with the latest liked result that is attached to no project and was not suggested lately.
			rows, err := tx.QueryContext(ctx, `SELECT x.origin_ref FROM media x
				WHERE x.account_id=?1 AND x.origin='chat' AND x.verdict='star' AND x.deleted_at IS NULL AND x.prompt<>'' AND NOT refused(x.prompt)
				AND NOT EXISTS(SELECT 1 FROM dream_chats d WHERE d.account_id=?1 AND d.chat_id=x.origin_ref)
				AND NOT EXISTS(SELECT 1 FROM dream_proposals q WHERE q.account_id=?1 AND q.key='chat:'||x.origin_ref
					AND (q.status<>'dismissed' OR q.decided_at>?2))
				GROUP BY x.origin_ref HAVING count(*)>=?3 ORDER BY max(x.id) DESC`,
				a.ID, time.Now().Add(-snooze).UnixMilli(), chatLeast)
			if err != nil {
				return err
			}
			candidates, err := store.Collect(rows, func(rows *sql.Rows) (id string, err error) { return id, rows.Scan(&id) })
			if err != nil {
				return err
			}
			chats, err := s.Chats.Conversations(ctx, tx, a.ID, candidates)
			if err != nil {
				return err
			}
			// A deleted chat's results keep its ID; the first candidate still a chat is the latest.
			for _, id := range candidates {
				if i := slices.IndexFunc(chats, func(c plugin.Conversation) bool { return c.ID == id }); i >= 0 {
					chat.id, chat.title, chat.instructions = id, chats[i].Title, chats[i].Instructions
					break
				}
			}
			if chat.id != "" {
				if chat.ids, chat.prompts, err = pairs(ctx, tx, `SELECT id,prompt FROM media WHERE account_id=? AND origin='chat' AND origin_ref=?
					AND verdict='star' AND deleted_at IS NULL AND prompt<>'' AND NOT refused(prompt) ORDER BY id DESC LIMIT 12`, a.ID, chat.id); err != nil {
					return err
				}
			}
		}
		likes, err := tx.QueryContext(ctx, `SELECT id,prompt FROM media WHERE account_id=? AND verdict='star' AND deleted_at IS NULL
			AND prompt!='' AND NOT refused(prompt) ORDER BY id DESC LIMIT 40`, a.ID)
		if err != nil {
			return err
		}
		defer likes.Close()
		for likes.Next() {
			var item likedPrompt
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
	taken = unrefused(taken, names...)
	var out []proposal
	for _, m := range misses {
		about := wanted(strings.Join(m.project.Brief.lines(), "\n"))
		m.notes = unrefused(m.notes, about)
		key, fallback, instruction := "brief", fmt.Sprintf("%d results missed the brief", len(m.ids)), missed(m.project, m.notes)
		if m.kept {
			key, fallback, instruction = "kept", fmt.Sprintf("%d results you liked share something the brief leaves out", len(m.ids)), kept(m.project, m.notes)
		}
		if before := unrefused(declined[m.project.ID], append(m.notes, about)...); len(before) > 0 {
			instruction += "\nEdits they declined before; propose nothing like them:\n- " + strings.Join(before, "\n- ")
		}
		reply, err := askDraft(ctx, s, a, instruction, func(reply *struct {
			Skip             bool
			Field, Text, Why string
		}) string {
			if reply.Skip {
				return ""
			}
			reply.Field = strings.ToLower(strings.TrimSpace(reply.Field))
			reply.Text = strings.TrimSpace(reply.Text)
			limit := 2048
			switch reply.Field {
			case "description":
				limit = maxDescription
			case "styles", "avoid":
			default:
				return `Set "field" to "description", "styles" or "avoid", or reply {"skip":true}.`
			}
			if reply.Text == "" || len(reply.Text) > limit {
				return `Your reply had no usable "text".`
			}
			return ""
		})
		if errors.Is(err, radiance.ErrUnusable) {
			continue
		}
		if err != nil {
			return out, err
		}
		if reply.Skip {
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
		out = append(out, proposal{by: "dream", Kind: "brief", key: key + ":" + strconv.FormatInt(id, 10) + ":" + reply.Field,
			Title: "Edit the Brief of " + m.project.Name, Why: truncateWhy(reply.Why, fallback),
			ProjectID: &id, Draft: draft, Evidence: m.ids[:min(len(m.ids), 6)]})
	}
	others := append(slices.Clone(names), taken...)
	chat.prompts = unrefused(chat.prompts, append(others, chat.title, chat.instructions)...)
	if len(chat.prompts) >= chatLeast {
		instruction := prompts.Lines("These are prompts of results a person liked in one chat. Write a Dream project that carries the chat on: a brief for new images of what they liked there. "+broadly+" If the prompts share no clear theme, or the theme matches an existing project ("+strings.Join(names, ", ")+")"+unlikeClause(taken)+", reply {\"skip\":true}.",
			prompts.JSON(`{`+newProject+`}`),
			whySpelling, prompts.Data("the chat's title, instructions and prompts below")) +
			"\nChat: " + chat.title + "\nIts standing instructions: " + chat.instructions + "\nPrompts of results they liked:\n- " + strings.Join(chat.prompts, "\n- ")
		reply, err := askDraft(ctx, s, a, instruction, func(reply *struct {
			Skip                                  bool
			Name, Description, Styles, Scope, Why string
			Examples                              []string
		}) string {
			if reply.Skip {
				return ""
			}
			return checkNewProject(reply.Name, reply.Description, reply.Styles, reply.Examples, names)
		})
		if err != nil && !errors.Is(err, radiance.ErrUnusable) {
			return out, err
		}
		draft := projectInput{Name: reply.Name, Brief: brief{Description: reply.Description, Styles: reply.Styles}, Enabled: true}
		// A brief that can't hold five different pictures is too narrow to suggest.
		if pictures := examples(reply.Examples); err == nil && !reply.Skip && pictures != nil && draft.valid() && !slices.Contains(names, strings.ToLower(draft.Name)) {
			out = append(out, proposal{by: "dream", Kind: "project", key: "chat:" + chat.id, Title: draft.Name,
				Why: truncateWhy(reply.Why, fmt.Sprintf("From %d results you liked in the chat %s", len(chat.ids), chat.title)), Draft: draft, Evidence: chat.ids[:min(len(chat.ids), 6)],
				Examples: pictures, Scope: radiance.Truncate(strings.TrimSpace(reply.Scope), 200)})
		}
	}
	browsed, err := s.fromBrowsing(ctx, a, names, taken)
	if err != nil {
		return out, err
	}
	out = append(out, browsed...)
	liked = safety.Keep(&others, liked, func(l likedPrompt) []string { return []string{l.prompt} })
	if len(liked) < likesLeast {
		return s.overlaps(ctx, a, out)
	}
	var list strings.Builder
	for i, item := range liked {
		fmt.Fprintf(&list, "%d. %s\n", i+1, strings.ReplaceAll(trimPrompt(item.prompt), "\n", " "))
	}
	instruction := "These are prompts of images a person liked, numbered. Only if there is a strong, genuinely recurring theme across at least four of them that is clearly distinct from existing projects (" +
		strings.Join(names, ", ") + ")" + unlikeClause(taken) + ", propose at most one new project; otherwise return {\"projects\":[]}. " + broadly + " " +
		prompts.JSON(`{"projects": [{`+newProject+`, "results": [<numbers>]}]}`) +
		"\n" + whySpelling + " " + prompts.Data("the prompts") + "\n" + list.String()
	reply, err := askDraft(ctx, s, a, instruction, func(reply *struct {
		Projects []struct {
			Name, Description, Styles, Scope, Why string
			Examples                              []string
			Results                               []int
		}
	}) string {
		if len(reply.Projects) == 0 {
			return ""
		}
		idea := reply.Projects[0]
		if problem := checkNewProject(idea.Name, idea.Description, idea.Styles, idea.Examples, names); problem != "" {
			return problem
		}
		var seen []int
		for _, n := range idea.Results {
			if n >= 1 && n <= len(liked) && !slices.Contains(seen, n) {
				seen = append(seen, n)
			}
		}
		if len(seen) < 4 {
			return `List at least four distinct prompt numbers in "results", or reply {"projects":[]}.`
		}
		return ""
	})
	if errors.Is(err, radiance.ErrUnusable) {
		return s.overlaps(ctx, a, out)
	}
	if err != nil {
		return out, err
	}
	for _, idea := range reply.Projects[:min(1, len(reply.Projects))] {
		var evidence []int64
		for _, n := range idea.Results {
			if n >= 1 && n <= len(liked) && !slices.Contains(evidence, liked[n-1].id) {
				evidence = append(evidence, liked[n-1].id)
			}
		}
		draft := projectInput{Name: idea.Name, Brief: brief{Description: idea.Description, Styles: idea.Styles}, Enabled: true}
		pictures := examples(idea.Examples)
		if len(evidence) < 4 || pictures == nil || !draft.valid() || slices.Contains(names, strings.ToLower(draft.Name)) {
			continue
		}
		out = append(out, proposal{by: "dream", Kind: "project", key: "project:" + strings.ToLower(draft.Name), Title: draft.Name,
			Why: truncateWhy(idea.Why, fmt.Sprintf("A theme in %d images you liked", len(evidence))), Draft: draft, Evidence: evidence,
			Examples: pictures, Scope: radiance.Truncate(strings.TrimSpace(idea.Scope), 200)})
	}
	return s.overlaps(ctx, a, out)
}

func truncateWhy(text, fallback string) string {
	text = strings.TrimSpace(text)
	if text == "" {
		return fallback
	}
	return radiance.Truncate(text, 160)
}

// unlikeClause names declined or pending project suggestions to stay distinct from.
func unlikeClause(taken []string) string {
	if len(taken) == 0 {
		return ""
	}
	return " and unlike these suggestions they declined or still have waiting (" + strings.Join(taken, "; ") + ")"
}

// whySpelling keeps a proposal's brief in the spelling of generation prompts and its reason in the
// person's.
const whySpelling = "Write the brief's fields in American English and \"why\" in Australian English."

// refusedDraft is a proposal the adults-only check refuses, which is dropped as an unusable reply is.
var refusedDraft = errors.Join(radiance.ErrUnusable, safety.ErrRefused)

// unrefused is the lines of what a proposal is written from that go together and with given.
func unrefused(lines []string, given ...string) []string { return safety.Keep(&given, lines, alone) }

// askDraft has the assistant model answer a proposal's instruction in a JSON object, read into T and
// checked by check (radiance.Write). What the account never wants is ruled out of every draft, and
// no model is asked where the instruction, but for what a brief avoids, is refused.
func askDraft[T any](ctx context.Context, s *service, a store.Account, instruction string, check func(*T) string) (T, error) {
	if s.Assistant == nil || s.Radiance == nil {
		return *new(T), errNoWriter
	}
	if safety.Refused(wanted(instruction)) {
		return *new(T), refusedDraft
	}
	steering, err := s.Taste.Steering(ctx, a.ID, "dream")
	if err != nil {
		return *new(T), err
	}
	if never := prompts.Never(steering.Phrases()); never != "" {
		instruction = never + "\n" + instruction
	}
	ctx = radiance.WithJob(ctx, "dream-proposal")
	ctx = radiance.WithUncensored(s.PreferUncensored(ctx, a), a.Access.Features["uncensoredModels"])
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return *new(T), err
	}
	draft, err := radiance.Write(ctx, []radiance.ChatMessage{{Role: "user", Content: instruction + "\n" + prompts.Adults}}, func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		return s.assistantReply(ctx, models, messages)
	}, check)
	if err != nil {
		return draft, err
	}
	// One that sexualises anyone not clearly an adult is dropped, not asked for again.
	if written, err := json.Marshal(draft); err != nil || safety.Refused(string(written)) {
		return *new(T), cmp.Or(err, refusedDraft)
	}
	return draft, nil
}

// Reviews: a result whose review keeps failing is set aside after reviewAttempts, retrying after
// a doubling delay; results older than a day are backfilled at most reviewBackfill a day per account.
const (
	reviewAttempts = 3
	reviewBackfill = 20
)

// unreviewed lists the members still waiting for a review, as a SQL condition on c (card), r
// (result) and x (media) for an account ?1 at time ?2.
var unreviewed = `c.account_id=?1 AND c.project_id IS NOT NULL AND c.status IN ('ready','decided') AND c.kind='image'
	AND NOT EXISTS(SELECT 1 FROM dream_members m WHERE m.card_id=c.id AND m.media_id=x.id
		AND (m.ai_score IS NOT NULL OR m.ai_attempts>=` + strconv.Itoa(reviewAttempts) + ` OR m.ai_due>?2))`

// reviewStartup queues accounts whose project results still wait for a review.
func (s *service) reviewStartup(ctx context.Context) error {
	return s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT DISTINCT c.account_id FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id AND d.active
			JOIN jobs j ON j.id=d.job_id JOIN media x ON x.job_id=j.id AND x.deleted_at IS NULL
			WHERE c.project_id IS NOT NULL AND c.status IN ('ready','decided') AND c.kind='image' AND NOT EXISTS(SELECT 1 FROM dream_members m
				WHERE m.card_id=c.id AND m.media_id=x.id AND (m.ai_score IS NOT NULL OR m.ai_attempts>=?))`, reviewAttempts)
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

// reviewStep scores the account's next unreviewed project image against its brief, then queues
// the next. Each review is one vision request with a thumbnail of at
// most 1 MiB and a short JSON reply.
func (s *service) reviewStep(ctx context.Context, account int64) error {
	ctx = radiance.WithJob(ctx, "dream-review")
	var item store.Media
	var cardID int64
	var b brief
	var raw []byte
	now := time.Now()
	day := now.UTC().Truncate(24 * time.Hour)
	var next *int64
	var mediaID int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var backfilled int
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM dream_members m JOIN dream_cards c ON c.id=m.card_id
			WHERE c.account_id=? AND m.ai_reviewed_at>=? AND c.created_at<?`, account, day.UnixMilli(), now.Add(-24*time.Hour).UnixMilli()).Scan(&backfilled); err != nil {
			return err
		}
		// Past results wait for tomorrow's budget once today's is spent; new ones go ahead.
		oldest := int64(0)
		if backfilled >= reviewBackfill {
			oldest = now.Add(-24 * time.Hour).UnixMilli()
		}
		err := tx.QueryRowContext(ctx, `SELECT c.id,x.id,p.description,p.styles,p.avoid,p.options FROM dream_cards c
			JOIN dream_projects p ON p.id=c.project_id JOIN dream_jobs d ON d.card_id=c.id AND d.active
			JOIN jobs j ON j.id=d.job_id JOIN media x ON x.job_id=j.id AND x.deleted_at IS NULL
			WHERE `+unreviewed+` AND c.created_at>=?3 ORDER BY c.id DESC LIMIT 1`, account, now.UnixMilli(), oldest).
			Scan(&cardID, &mediaID, &b.Description, &b.Styles, &b.Avoid, &raw)
		if errors.Is(err, sql.ErrNoRows) {
			// Wake for the earliest retry, or tomorrow's backfill.
			return tx.QueryRowContext(ctx, `SELECT min(m.ai_due) FROM dream_members m JOIN dream_cards c ON c.id=m.card_id
				WHERE c.account_id=? AND m.ai_score IS NULL AND m.ai_attempts<? AND m.ai_due>?`, account, reviewAttempts, now.UnixMilli()).Scan(&next)
		}
		if err == nil {
			b.cast, err = s.optionLines(ctx, tx, account, raw)
		}
		return err
	})
	if err != nil {
		return err
	}
	if cardID != 0 {
		if item, err = s.Store.Media(ctx, account, mediaID); err != nil {
			return err
		}
	}
	if cardID == 0 {
		if next != nil {
			s.reviews.schedule(account, time.UnixMilli(*next))
		} else if oldestWaiting, err := s.backfillWaiting(ctx, account); err == nil && oldestWaiting {
			s.reviews.schedule(account, day.Add(24*time.Hour))
		}
		return nil
	}
	image, err := s.Media.ThumbnailURL(item, 1<<20)
	var text string
	if err == nil {
		err = s.Background.Do(ctx, radiance.Vision, s.Models.Vision, func(ctx context.Context) (err error) {
			prompt := prompts.Lines("Score how well this image meets the brief from 1 (misses it) to 10 (meets it).",
				prompts.JSON(`{"score": 7, "note": "<one short line on what misses or works>"}`),
				prompts.Data("the brief below")) + "\n" + strings.Join(b.lines(), "\n")
			text, err = s.Radiance.Vision(radiance.WithJSONObject(ctx), s.Models.Vision, prompt, []string{image})
			return err
		})
	}
	// A busy Radiance holds the review for Background's next turn without counting against it.
	if radiance.Busy(err) && ctx.Err() == nil {
		return errRetry
	}
	var reply struct {
		Score int
		Note  string
	}
	if err != nil || radiance.ReplyJSON(text, &reply) != nil || reply.Score < 1 || reply.Score > 10 {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return s.reviewFailed(ctx, account, cardID, item.ID)
	}
	note := radiance.Truncate(strings.TrimSpace(reply.Note), 300)
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO dream_members(card_id,media_id,ai_score,ai_note,ai_reviewed_at) VALUES (?,?,?,?,?)
			ON CONFLICT(card_id,media_id) DO UPDATE SET ai_score=excluded.ai_score,ai_note=excluded.ai_note,ai_reviewed_at=excluded.ai_reviewed_at`,
			cardID, item.ID, reply.Score, note, now.UnixMilli())
		return err
	})
	if err != nil {
		return err
	}
	plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: cardID, Reviewed: item.ID, AIScore: reply.Score})
	if reply.Score <= missScore {
		s.proposals.signal(account)
	}
	s.reviews.signal(account)
	return nil
}

// reviewFailed counts a failed review, setting the result aside after reviewAttempts and
// otherwise retrying it after a doubling delay, while the next result goes ahead.
func (s *service) reviewFailed(ctx context.Context, account, card, media int64) error {
	var attempts int
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO dream_members(card_id,media_id,ai_attempts,ai_due) VALUES (?,?,1,?)
			ON CONFLICT(card_id,media_id) DO UPDATE SET ai_attempts=ai_attempts+1,
			ai_due=?3+60000*(1<<ai_attempts) RETURNING ai_attempts`, card, media, time.Now().Add(time.Minute).UnixMilli()).Scan(&attempts)
	})
	if err == nil {
		s.reviews.signal(account)
	}
	return err
}

// backfillWaiting reports whether past results still wait for a review.
func (s *service) backfillWaiting(ctx context.Context, account int64) (bool, error) {
	var waiting bool
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id AND d.active
			JOIN jobs j ON j.id=d.job_id JOIN media x ON x.job_id=j.id AND x.deleted_at IS NULL
			WHERE `+unreviewed+`)`, account, time.Now().UnixMilli()).Scan(&waiting)
	})
	return waiting, err
}

const briefEdit = `{"field": "description|styles|avoid", "text": "<the updated field>", "why": "<one short line>"}`

// missed asks for a brief edit from the notes on why a project's recent results missed it.
func missed(p project, notes []string) string {
	return prompts.Lines("Several recent results of a Dream project missed its brief. Only if the miss notes reveal a clear, recurring gap in the brief itself, make the smallest targeted edit to one field (preserving the person's intent and voice). If the misses are unrelated model hiccups rather than a brief issue, reply {\"skip\":true}.",
		prompts.JSON(briefEdit), whySpelling, prompts.Data("the brief and notes below")) +
		"\n" + strings.Join(p.Brief.lines(), "\n") +
		"\nWhy recent results missed:\n- " + strings.Join(notes, "\n- ")
}

// kept asks for a brief edit towards what the project's results they liked share.
func kept(p project, liked []string) string {
	return prompts.Lines("These are prompts of a Dream project's recent results that the person liked. Only if they share a clear, recurring quality the brief does not already ask for, make the smallest targeted edit to one field (preserving the person's intent and voice) so new results lean that way. If the brief already covers what they share, reply {\"skip\":true}.",
		prompts.JSON(briefEdit), whySpelling, prompts.Data("the brief and prompts below")) +
		"\n" + strings.Join(p.Brief.lines(), "\n") +
		"\nPrompts of results they liked:\n- " + strings.Join(liked, "\n- ")
}

// pairs reads a query's rows of a result and a line about it.
func pairs(ctx context.Context, tx *sql.Tx, query string, args ...any) (ids []int64, lines []string, err error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var line string
		if err := rows.Scan(&id, &line); err != nil {
			return nil, nil, err
		}
		ids, lines = append(ids, id), append(lines, strings.ReplaceAll(trimPrompt(line), "\n", " "))
	}
	return ids, lines, rows.Err()
}

// likeness is how alike a set of images' least alike pair looks, by cosine similarity of their unit
// vectors; ok is false until every image has one.
func likeness(ids []int64, vectors map[int64][]float32) (float64, bool) {
	least := math.Inf(1)
	for i, a := range ids {
		for _, b := range ids[i+1:] {
			x, y := vectors[a], vectors[b]
			if x == nil || y == nil || len(x) != len(y) {
				return 0, false
			}
			var dot float64
			for k := range x {
				dot += float64(x[k]) * float64(y[k])
			}
			least = min(least, dot)
		}
	}
	return least, len(ids) >= 2
}
