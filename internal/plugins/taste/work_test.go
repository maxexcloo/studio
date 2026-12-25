package taste

import (
	"database/sql"
	"fmt"
	"slices"
	"testing"
	"time"
)

func TestNextTakesTheAccountDueFirstInOrder(t *testing.T) {
	s, first := tasteStore(t)
	second, err := s.Store.Account(t.Context(), "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	later := time.Now().Add(time.Hour).UnixMilli()
	write(t, s, func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO taste_work(account_id,key,text,due) VALUES
			(?1,'waiting','',?3),(?2,'b','',0),(?1,'c','',1),(?2,'a','',0),(?1,'d','',0)`, first.ID, second.ID, later)
		return err
	})
	account, batch, err := s.next(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	var keys []string
	for _, item := range batch {
		keys = append(keys, item.key)
	}
	if account != second.ID || !slices.Equal(keys, []string{"b", "a"}) {
		t.Fatalf("account %d took %v, want %d to take [b a]", account, keys, second.ID)
	}
}

func BenchmarkNextWork(b *testing.B) {
	s, a := tasteStore(b)
	if err := s.Store.Write(b.Context(), func(tx *sql.Tx) error {
		for i := range 5000 {
			if _, err := tx.Exec("INSERT INTO taste_work(account_id,key,text) VALUES (?,?,'')", a.ID, fmt.Sprint(i)); err != nil {
				return err
			}
		}
		// Studio gathers these at every start, and they are what made the planner run the join badly.
		_, err := tx.Exec("ANALYZE")
		return err
	}); err != nil {
		b.Fatal(err)
	}
	for b.Loop() {
		if _, batch, err := s.next(b.Context()); err != nil || len(batch) != 16 {
			b.Fatal(len(batch), err)
		}
	}
}

// Without an embedding model Taste asks for no vectors and leaves no work behind.
func TestNoEmbeddingModelQueuesNoWork(t *testing.T) {
	s, a := tasteStore(t)
	if _, err := s.vectors(t.Context(), a.ID, []sample{{prompt: "a gum tree"}}); err != nil {
		t.Fatal(err)
	}
	if worked, next, err := s.cycle(t.Context()); err != nil || worked || !next.IsZero() {
		t.Fatalf("cycle: %v %v %v", worked, next, err)
	}
	if account, batch, err := s.next(t.Context()); err != nil || len(batch) != 0 {
		t.Fatalf("account %d has work waiting: %v %v", account, batch, err)
	}
}
