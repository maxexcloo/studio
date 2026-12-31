package compare

import (
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"reflect"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// compared is a comparison of four items, 1 to 4 with the verdicts given, and item 5 outside it. The third
// is hidden. published collects each event as its name and what it changed.
type compared struct {
	*service
	account   accounts.Account
	published []string
}

func newCompared(t *testing.T, verdicts ...string) *compared {
	t.Helper()
	ctx := t.Context()
	db, owner := testsqlite.OpenOwned(t)
	files, _ := fs.Sub(migrations, "migrations")
	if err := db.MigratePlugin(ctx, "compare", files); err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "INSERT INTO comparisons(id,account_id,title,prompt,created_at) VALUES (1,?,'Gums','a gum',1)", owner); err != nil {
			return err
		}
		for i, verdict := range verdicts {
			id := i + 1
			if _, err := tx.ExecContext(ctx, `INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict,hidden)
				VALUES (?,?,'image',?,1,1,0,'image/png','','m',1,?,?)`, id, owner, fmt.Sprint(id), verdict, id == 3); err != nil {
				return err
			}
			if id == 5 {
				continue
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO comparison_variants(comparison_id,position,label,kind,model,request,media_id) VALUES (1,?,'','image','m','{}',?)", i, id); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	c := &compared{account: accounts.Account{ID: owner}}
	c.service = &service{Services: plugin.Services{Store: db, Publish: func(_ int64, event string, payload any) error {
		switch p := payload.(type) {
		case items.Media:
			event += fmt.Sprintf(" %d %s", p.ID, p.Verdict)
		case change:
			event += fmt.Sprintf(" %d %s", p.ID, p.Action)
		}
		c.published = append(c.published, event)
		return nil
	}}}
	return c
}

// stored reads the winner, 0 for none, whether it was picked now or before, and every item's verdict in
// order; whatever was picked then counts as before.
func (c *compared) stored(t *testing.T) string {
	t.Helper()
	var out string
	if err := c.Store.Write(t.Context(), func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(t.Context(), `SELECT coalesce(winner_id,0)||iif(picked_at IS NULL,'',iif(picked_at=1,' before',' now'))||': '||
			(SELECT group_concat(verdict,' ' ORDER BY id) FROM media) FROM comparisons WHERE id=1`).Scan(&out); err != nil {
			return err
		}
		_, err := tx.ExecContext(t.Context(), "UPDATE comparisons SET picked_at=1 WHERE picked_at IS NOT NULL")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestPickingAWinnerLikesItAlone(t *testing.T) {
	t.Parallel()
	c := newCompared(t, "neutral", "star", "star", "hide", "star")
	pick := func(id int64) error {
		form := pickForm{named: named{1}}
		if id != 0 {
			form.MediaID = &id
		}
		c.published = nil
		_, err := c.pick(t.Context(), c.account, form)
		return err
	}
	for _, step := range []struct {
		name          string
		pick          int64
		stored        string
		verdictEvents []string
		// nothing is a step that changes nothing, which publishes nothing.
		nothing bool
	}{
		// A hidden item isn't a result, and one outside the comparison isn't its to change.
		{"the first", 1, "1 now: star neutral star hide star", []string{" 1 star", " 2 neutral"}, false},
		{"the same again", 1, "1 before: star neutral star hide star", nil, true},
		{"one disliked", 4, "4 now: neutral neutral star star star", []string{" 1 neutral", " 4 star"}, false},
		{"none", 0, "0: neutral neutral star neutral star", []string{" 4 neutral"}, false},
		{"none again", 0, "0: neutral neutral star neutral star", nil, true},
	} {
		if err := pick(step.pick); err != nil {
			t.Fatalf("%s: %v", step.name, err)
		}
		if got := c.stored(t); got != step.stored {
			t.Errorf("%s: %s, want %s", step.name, got, step.stored)
		}
		var want []string
		for _, e := range step.verdictEvents {
			want = append(want, items.MediaVerdict.Name()+e)
		}
		if !step.nothing {
			want = append(want, comparisonChanged.Name()+" 1 picked")
		}
		if !reflect.DeepEqual(c.published, want) {
			t.Errorf("%s: published %q, want %q", step.name, c.published, want)
		}
	}
}

// A winner disliked since is liked again by picking it again.
func TestPickingADislikedWinnerAgainLikesIt(t *testing.T) {
	t.Parallel()
	c := newCompared(t, "neutral", "neutral")
	ctx, id, disliked := t.Context(), int64(1), "hide"
	if _, err := c.pick(ctx, c.account, pickForm{named{1}, &id}); err != nil {
		t.Fatal(err)
	}
	if err := c.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := items.SetVerdict(ctx, tx, c.account.ID, id, &disliked)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := c.pick(ctx, c.account, pickForm{named{1}, &id}); err != nil {
		t.Fatal(err)
	}
	if got := c.stored(t); got != "1 now: star neutral" {
		t.Errorf("%s", got)
	}
}

// Clearing a pick takes only the winner's like, not one a person gave another result since.
func TestClearingAWinnerKeepsOtherLikes(t *testing.T) {
	t.Parallel()
	c := newCompared(t, "neutral", "neutral")
	ctx, id := t.Context(), int64(1)
	if _, err := c.pick(ctx, c.account, pickForm{named{1}, &id}); err != nil {
		t.Fatal(err)
	}
	liked := "star"
	if err := c.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := items.SetVerdict(ctx, tx, c.account.ID, 2, &liked)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := c.pick(ctx, c.account, pickForm{named: named{1}}); err != nil || c.stored(t) != "0: neutral star" {
		t.Errorf("%s, %v", c.stored(t), err)
	}
}

func isMissing(err error) bool {
	refusal, ok := errors.AsType[plugin.ToolError](err)
	return ok && refusal.Status == 404
}

func TestAPickOutsideTheComparisonIsRefused(t *testing.T) {
	t.Parallel()
	c := newCompared(t, "neutral", "neutral", "neutral", "neutral", "neutral")
	before := c.stored(t)
	other := accounts.Account{ID: c.account.ID + 1}
	for name, p := range map[string]struct {
		account accounts.Account
		id      int64
		media   int64
	}{
		"a hidden result":            {c.account, 1, 3},
		"an item not compared":       {c.account, 1, 5},
		"no such comparison":         {c.account, 2, 1},
		"another account's":          {other, 1, 1},
		"an item that doesn't exist": {c.account, 1, 9},
	} {
		if _, err := c.pick(t.Context(), p.account, pickForm{named{p.id}, &p.media}); !isMissing(err) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if after := c.stored(t); after != before || c.published != nil {
		t.Errorf("a refused pick left %s and published %q", after, c.published)
	}
}

func TestAnArchivedComparisonTakesNoChangeUntilItIsRestored(t *testing.T) {
	t.Parallel()
	c := newCompared(t, "neutral", "neutral")
	ctx, it, id := t.Context(), named{1}, int64(1)
	rename := func(title string) error {
		_, err := c.edit(ctx, c.account, titleForm{it, title})
		return err
	}
	for _, title := range []string{"", "  ", strings.Repeat("é", 201)} {
		if err := rename(title); err != errInput {
			t.Errorf("a title of %d letters: %v", len(title), err)
		}
	}
	if err := rename(" " + strings.Repeat("é", 200) + " "); err != nil {
		t.Fatal(err)
	}
	if got, err := c.one(ctx, c.account.ID, 1); err != nil || got.Title != strings.Repeat("é", 200) {
		t.Errorf("renamed to %q, %v", got.Title, err)
	}
	if _, err := c.restore(ctx, c.account, it); !isMissing(err) {
		t.Errorf("restoring one not archived: %v", err)
	}
	if _, err := c.archive(ctx, accounts.Account{ID: c.account.ID + 1}, it); !isMissing(err) {
		t.Errorf("archiving another account's: %v", err)
	}
	if _, err := c.archive(ctx, c.account, it); err != nil {
		t.Fatal(err)
	}
	if listed, err := c.list(ctx, c.account.ID, "", ""); err != nil || len(listed.Comparisons) != 0 {
		t.Errorf("listed an archived comparison: %+v, %v", listed, err)
	}
	if _, err := c.archive(ctx, c.account, it); !isMissing(err) {
		t.Errorf("archiving it twice: %v", err)
	}
	if err := rename("Gums"); !isMissing(err) {
		t.Errorf("renaming it: %v", err)
	}
	if _, err := c.pick(ctx, c.account, pickForm{it, &id}); !isMissing(err) {
		t.Errorf("picking its winner: %v", err)
	}
	if _, err := c.restore(ctx, c.account, it); err != nil {
		t.Fatal(err)
	}
	if want := []string{comparisonChanged.Name() + " 1 edited", comparisonChanged.Name() + " 1 archived", comparisonChanged.Name() + " 1 restored"}; !reflect.DeepEqual(c.published, want) {
		t.Errorf("published %q", c.published)
	}
}
