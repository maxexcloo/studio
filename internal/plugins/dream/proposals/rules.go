package proposals

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/database"
)

// variety is the line a Vary proposal adds to a brief's description.
const variety = "vary the setting, pose, framing and lighting from one result to the next"

// issues maps a kind of problem a report names, as the report form does, to what a brief avoids for it.
var issues = []struct{ kind, avoid string }{
	{"Anatomy", "distorted anatomy"}, {"Artefacts", "visual artifacts"}, {"Face", "distorted faces"}, {"Hands", "malformed hands"},
	{"Pose", "people placed as no real body could be"}, {"Text", "garbled text"}, {"Wrong Subject", "drifting from the subject"},
}

// reports says whether a report names a kind of problem: the form lists the kinds chosen between commas, and
// an assistant puts one before what it saw, as in "Hands: six fingers". Words that only mention one, such as
// "the wall's texture" or "the hands are fine", name none.
func reports(report, kind string) bool {
	for part := range strings.FieldsFuncSeq(report, func(r rune) bool { return r == ',' || r == ';' || r == '\n' }) {
		if named, _, _ := strings.Cut(part, ":"); strings.EqualFold(strings.TrimSpace(named), kind) {
			return true
		}
	}
	return false
}

// ruleProposals are the proposals Dream makes from its own records: a project's pacing from its
// like rate and how alike its results look, and brief edits from recurring reported issues.
func ruleProposals(ctx context.Context, tx *sql.Tx, account int64) ([]wire.Proposal, error) {
	var out []wire.Proposal
	rows, err := tx.QueryContext(ctx, "SELECT "+projects.ProjectFields+projects.ProjectCounts+` FROM dream_projects p
		WHERE p.account_id=? AND p.enabled AND NOT p.archived ORDER BY p.id`, account)
	if err != nil {
		return nil, err
	}
	known, err := database.Collect(rows, func(rows *sql.Rows) (wire.Project, error) { return projects.ScanProject(rows) })
	if err != nil {
		return nil, err
	}
	for _, p := range known {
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
			return database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
		}
		if judged >= judgedLeast && float64(liked) < likeLow*float64(judged) {
			draft := p.Input()
			draft.Enabled, draft.Version = false, p.Version
			evidence, err := judgedLately()
			if err != nil {
				return nil, err
			}
			out = append(out, wire.Proposal{By: "dream", Kind: "pacing", Key: "pacing:pause:" + strconv.FormatInt(id, 10), Title: "Disable " + p.Name, Why: why, ProjectID: &id, Draft: draft, Evidence: evidence})
		} else if judged >= judgedLeast && float64(liked) >= likeHigh*float64(judged) && !p.Favoured {
			draft := p.Input()
			draft.Favoured, draft.Version = true, p.Version
			evidence, err := judgedLately()
			if err != nil {
				return nil, err
			}
			out = append(out, wire.Proposal{By: "dream", Kind: "pacing", Key: "pacing:favour:" + strconv.FormatInt(id, 10), Title: "Higher Priority for " + p.Name, Why: why, ProjectID: &id, Draft: draft, Evidence: evidence})
		}
		varied := strings.TrimSpace(p.Brief.Description + "\n" + variety)
		if !strings.Contains(strings.ToLower(p.Brief.Description), variety) && len(varied) <= wire.MaxDescription {
			alike, err := converging(ctx, tx, account, p.ID)
			if err != nil {
				return nil, err
			}
			if len(alike) > 0 {
				draft := p.Input()
				draft.Brief.Description, draft.Version = varied, p.Version
				out = append(out, wire.Proposal{By: "dream", Kind: "pacing", Key: "pacing:vary:" + strconv.FormatInt(id, 10), Title: "Vary " + p.Name,
					Why: "Its recent results look alike", ProjectID: &id, Draft: draft, Evidence: alike})
			}
		}
		rows, err := tx.QueryContext(ctx, `SELECT x.id,x.issue FROM dream_members m JOIN dream_cards c ON c.id=m.card_id
			JOIN media x ON x.id=m.media_id WHERE c.account_id=?1 AND x.account_id=?1 AND c.project_id=?2 AND x.issue<>''
			AND x.deleted_at IS NULL AND c.created_at>?3 ORDER BY x.id DESC LIMIT 100`, account, p.ID, time.Now().Add(-snooze).UnixMilli())
		if err != nil {
			return nil, err
		}
		found := map[string][]int64{}
		for rows.Next() {
			var media int64
			var note string
			if err := rows.Scan(&media, &note); err != nil {
				rows.Close()
				return nil, err
			}
			for _, issue := range issues {
				if reports(note, issue.kind) && !slices.Contains(found[issue.avoid], media) {
					found[issue.avoid] = append(found[issue.avoid], media)
				}
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
		for _, issue := range issues {
			evidence := found[issue.avoid]
			if len(evidence) < issueLeast || strings.Contains(strings.ToLower(p.Brief.Avoid), issue.avoid) {
				continue
			}
			draft := p.Input()
			draft.Version = p.Version
			draft.Brief.Avoid = strings.TrimPrefix(draft.Brief.Avoid+", "+issue.avoid, ", ")
			if len(draft.Brief.Avoid) > 2048 {
				continue
			}
			out = append(out, wire.Proposal{By: "dream", Kind: "brief", Key: "issue:" + strconv.FormatInt(id, 10) + ":" + issue.avoid,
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
	return learn.Alike(ctx, tx, `SELECT DISTINCT x.id,v.vector FROM dream_members m JOIN dream_cards c ON c.id=m.card_id
		JOIN media x ON x.id=m.media_id JOIN media_vectors v ON v.media_id=x.id WHERE c.account_id=?1 AND x.account_id=?1
		AND c.project_id=?2 AND x.kind='image' AND x.deleted_at IS NULL ORDER BY x.id DESC LIMIT ?3`, account, project, 2*learn.SameWindow)
}
