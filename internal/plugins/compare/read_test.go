package compare

import (
	"database/sql"
	"fmt"
	"io/fs"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func written[T any](seed *T) string {
	if seed == nil {
		return "none"
	}
	return fmt.Sprint(*seed)
}

// A comparison opens and lists whatever its seeds, each exactly as asked for, with the one its variants share.
func TestAComparisonKeepsItsSeedsExactly(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner := testsqlite.OpenOwned(t)
	files, _ := fs.Sub(migrations, "migrations")
	if err := db.MigratePlugin(ctx, "compare", files); err != nil {
		t.Fatal(err)
	}
	s := &service{Services: plugin.Services{Store: db}}
	for id, c := range map[int64]struct{ first, second, shared string }{
		1: {"7", "7", "7"},
		2: {"7", "8", "none"},
		3: {"18446744073709551615", "18446744073709551615", "18446744073709551615"},
		// As floats these are one number.
		4: {"9223372036854775808", "9223372036854775809", "none"},
		5: {"7", "none", "none"},
	} {
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			if _, err := tx.ExecContext(ctx, "INSERT INTO comparisons(id,account_id,title,prompt,created_at) VALUES (?,?,'','',1)", id, owner); err != nil {
				return err
			}
			for position, seed := range []string{c.first, c.second} {
				request := `{"seed":` + seed + `}`
				if seed == "none" {
					request = "{}"
				}
				if _, err := tx.ExecContext(ctx, "INSERT INTO comparison_variants(comparison_id,position,label,kind,model,request) VALUES (?,?,'','image','m',?)", id, position, request); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		got, err := s.one(ctx, owner, id)
		if err != nil || len(got.Variants) != 2 {
			t.Errorf("a comparison of %s and %s opened as %+v, %v", c.first, c.second, got, err)
			continue
		}
		if first, second := written(got.Variants[0].Seed), written(got.Variants[1].Seed); first != c.first || second != c.second || written(got.Seed) != c.shared {
			t.Errorf("seeds %s and %s, sharing %s; want %s and %s, sharing %s", first, second, written(got.Seed), c.first, c.second, c.shared)
		}
	}
	if listed, err := s.list(ctx, owner, "", ""); err != nil || len(listed.Comparisons) != 5 {
		t.Errorf("listed %d comparisons, %v", len(listed.Comparisons), err)
	}
}
