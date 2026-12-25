package taste

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
)

func TestNextTakesTheAccountDueFirstInOrder(t *testing.T) {
	t.Parallel()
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
	t.Parallel()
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

// refusingEmbedder refuses any request holding the text "refused".
type refusingEmbedder struct{ alone int }

func (e *refusingEmbedder) Embed(_ context.Context, _ string, inputs []string) ([][]float64, error) {
	if slices.Contains(inputs, "refused") {
		if len(inputs) == 1 {
			e.alone++
		}
		return nil, errors.New("refused")
	}
	return slices.Repeat([][]float64{{1, 0}}, len(inputs)), nil
}

func TestATextACloudModelRefusesHoldsBackOnlyItself(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	e := &refusingEmbedder{}
	s.model, s.embedder, s.Background = "cloud/embedder", e, radiance.NewBackground(nil, radiance.Window{}, 60000)
	samples := []sample{{prompt: "a gum tree"}, {prompt: "refused"}, {prompt: "a harbour"}}
	made := func() (n int) {
		t.Helper()
		vectors, err := s.vectors(t.Context(), a.ID, samples)
		if err != nil {
			t.Fatal(err)
		}
		for _, v := range vectors {
			if v != nil {
				n++
			}
		}
		return n
	}
	made()
	for range 10 {
		if _, _, err := s.cycle(t.Context()); err != nil {
			t.Fatal(err)
		}
		write(t, s, func(tx *sql.Tx) error {
			_, err := tx.Exec("UPDATE taste_work SET due=0 WHERE due<9e18")
			return err
		})
	}
	if n := made(); n != 2 || e.alone != 6 {
		t.Fatalf("%d vectors made, the refused text asked for %d times, want 2 and 6", n, e.alone)
	}
	if worked, next, err := s.cycle(t.Context()); err != nil || worked || !next.IsZero() {
		t.Fatalf("a text given up on still wakes Taste: %v %v %v", worked, next, err)
	}
}

// Work queued under one embedding model would file another's vectors under its keys.
func TestSwitchingModelDropsTheOldModelsWork(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	s.embedder = &refusingEmbedder{}
	for _, model := range []string{"local", "cloud/embedder"} {
		s.model = model
		if _, err := s.vectors(t.Context(), a.ID, []sample{{prompt: "a gum tree"}}); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.dropStale(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, batch, err := s.next(t.Context()); err != nil || len(batch) != 1 || batch[0].key != s.key(batch[0].text) {
		t.Fatalf("queued after switching: %+v %v", batch, err)
	}
}
