package legacy

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/compare"
)

// legacyComparison is a record of legacy's comparisons document: one variant per job, or per
// chosen item where Compare Selected took several from one job.
type legacyComparison struct {
	ID, OwnerID, CreatedAt, Title, Vote, WinnerItemID string
	JobIDs, ItemIDs, Labels                           []string
}

// placeholderTitle matches the titles legacy replaced with its variants' subject: "Compare" and
// "Compare Steps" without one.
var placeholderTitle = regexp.MustCompile(`^Compare\b[^:]*$`)

// comparisons imports legacy comparisons as comparisons of the media their variants made, once
// the gallery is imported. Studio's edits stand until legacy changes the comparison.
func (i *importer) comparisons(ctx context.Context) error {
	var raw string
	err := i.source.db.QueryRowContext(ctx, "SELECT value FROM studio_documents WHERE name='comparisons'").Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var records []legacyComparison
	if err := json.Unmarshal([]byte(raw), &records); err != nil {
		return err
	}
	ratings, err := i.comparisonRatings(ctx)
	if err != nil {
		return err
	}
	var changed []compare.Imported
	for _, c := range records {
		i.compared = append(i.compared, c.ID)
		account, ok := i.owners[c.OwnerID]
		if !ok {
			i.mismatch("comparison owner missing from accounts", c.ID)
			continue
		}
		imported := compare.Imported{Key: c.ID, Account: account, Rating: "neutral"}
		if title := strings.TrimSpace(c.Title); !placeholderTitle.MatchString(title) {
			imported.Title = title
		}
		if at, err := time.Parse(time.RFC3339, c.CreatedAt); err == nil {
			imported.CreatedAt = at.UnixMilli()
		}
		switch ratings[c.OwnerID][c.ID] {
		case "liked":
			imported.Rating = "like"
		case "disliked":
			imported.Rating = "dislike"
		}
		// Legacy lists a comparison while one of its variants has a result, so a variant legacy
		// deleted, or whose job failed or never finished, is gone rather than missing.
		var listed int
		for n, job := range c.JobIDs {
			item := ""
			if n < len(c.ItemIDs) {
				item = c.ItemIDs[n]
			}
			ref := itemRef{c.OwnerID, item}
			id := i.items[ref]
			if item == "" {
				ref = itemRef{c.OwnerID, job}
				id = cmp.Or(i.outputs[outputRef{ref, 0}], i.jobs[ref])
			}
			if id == 0 {
				switch {
				case i.deleted[ref]:
					i.note("comparison variant deleted in Studio Next")
				case !i.finished[ref]:
					i.note("comparison variant gone from legacy")
				default:
					listed++
					i.mismatch("unresolved comparison variant", c.ID+": job "+job+", item "+item)
				}
				continue
			}
			listed++
			label := ""
			if n < len(c.Labels) {
				label = c.Labels[n]
			}
			imported.MediaIDs, imported.Labels = append(imported.MediaIDs, id), append(imported.Labels, label)
			if job == c.Vote && (c.WinnerItemID == "" || c.WinnerItemID == item) {
				imported.WinnerID = &id
			}
		}
		// A comparison of fewer than two results means nothing, so it is left out.
		if listed == 0 {
			i.note("comparison with no variant left")
			continue
		}
		if listed == 1 {
			i.note("comparison with one variant left")
			continue
		}
		// Studio compares at least two media.
		if len(imported.MediaIDs) < 2 {
			i.mismatch("comparison without two imported variants", c.ID)
			continue
		}
		if !i.dry && i.changed("comparison", c.ID, rowHash(imported)) {
			changed = append(changed, imported)
		}
	}
	if i.dry {
		return nil
	}
	return compare.Import(ctx, i.db, changed)
}

// comparisonRatings reads each account's comparison ratings, by legacy account and comparison.
func (i *importer) comparisonRatings(ctx context.Context) (map[string]map[string]string, error) {
	owners := i.hashedOwners()
	rows, err := i.source.db.QueryContext(ctx, "SELECT name,value FROM studio_documents WHERE name LIKE 'comparison-ratings:%'")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]map[string]string{}
	for rows.Next() {
		var name, value string
		if err := rows.Scan(&name, &value); err != nil {
			return nil, err
		}
		owner, ok := owners[strings.TrimPrefix(name, "comparison-ratings:")]
		var ratings map[string]string
		if !ok || json.Unmarshal([]byte(value), &ratings) != nil {
			i.mismatch("invalid comparison ratings", name)
			continue
		}
		out[owner] = ratings
	}
	return out, rows.Err()
}
