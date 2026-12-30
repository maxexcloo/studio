package dreamtest

import (
	"context"
	"database/sql"
	"encoding/binary"
	"math"
	"math/rand/v2"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Shelf adds rows to a fresh store and reads what Dream would start from.
type Shelf struct {
	T  *testing.T
	DB *store.Store
	A  accounts.Account
}

func NewShelf(t *testing.T) Shelf {
	db, a := DreamStore(t)
	return Shelf{t, db, a}
}

// Add inserts a row of a table, named by its columns, and returns its ID.
func (g Shelf) Add(table string, row map[string]any) (id int64) {
	g.T.Helper()
	columns, marks, values := "account_id", "?", []any{g.A.ID}
	for name, value := range row {
		columns, marks, values = columns+","+name, marks+",?", append(values, value)
	}
	if err := g.DB.Write(g.T.Context(), func(tx *sql.Tx) error {
		return tx.QueryRow("INSERT INTO "+table+"("+columns+") VALUES ("+marks+") RETURNING id", values...).Scan(&id)
	}); err != nil {
		g.T.Fatal(err)
	}
	return id
}

func (g Shelf) Exec(query string, args ...any) {
	g.T.Helper()
	if err := g.DB.Write(g.T.Context(), func(tx *sql.Tx) error { _, err := tx.Exec(query, args...); return err }); err != nil {
		g.T.Fatal(err)
	}
}

func with(row, more map[string]any) map[string]any {
	for name, value := range more {
		row[name] = value
	}
	return row
}

func (g Shelf) Image(prompt string, more map[string]any) int64 {
	g.T.Helper()
	return g.Add("media", with(map[string]any{"kind": "image", "path": "x", "width": 1, "height": 1, "duration": 0, "mime": "image/png", "prompt": prompt, "model": "m", "created_at": 0}, more))
}

// Job is a job of a kind that refers to a picture.
func (g Shelf) Job(kind, status string, picture int64, at int64) int64 {
	g.T.Helper()
	id := g.Add("jobs", map[string]any{"kind": kind, "model": "m", "request": "{}", "status": status, "created_at": at, "updated_at": at})
	g.Exec("INSERT INTO job_references(job_id,position,media_id,role) VALUES (?,0,?,?)", id, picture, map[string]string{"video": "start", "image": "reference"}[kind])
	return id
}

// Clip is a finished clip that starts on a picture.
func (g Shelf) Clip(picture int64, more map[string]any) int64 {
	g.T.Helper()
	return g.Image("it sways", with(map[string]any{"kind": "video", "mime": "video/mp4", "job_id": g.Job("video", "done", picture, 0)}, more))
}

func (g Shelf) Card(kind, source, status string, more map[string]any) int64 {
	g.T.Helper()
	return g.Add("dream_cards", with(map[string]any{"format": "single", "kind": kind, "source": source, "status": status, "prompt": "p", "reason": "r",
		"created_at": time.Now().UnixMilli()}, more))
}

func (g Shelf) Choose(card, media int64, choice string) {
	g.T.Helper()
	g.Exec("INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,?)", card, media, choice)
}

func (g Shelf) Read(read func(ctx context.Context, tx *sql.Tx) error) {
	g.T.Helper()
	if err := g.DB.Read(g.T.Context(), func(tx *sql.Tx) error { return read(g.T.Context(), tx) }); err != nil {
		g.T.Fatal(err)
	}
}

var Star = map[string]any{"verdict": "star"}

// Angled is a unit vector at an angle from the first axis, so two of them are cos(difference) alike.
func Angled(angle float64) []float32 {
	return []float32{float32(math.Cos(angle)), float32(math.Sin(angle))}
}

// ComparisonCard adds a comparison card; with sides, a job made each side's result, with its vector
// where it has one.
func ComparisonCard(t *testing.T, tx *sql.Tx, account int64, status, subject string, age int64, sides [][]float32) int64 {
	t.Helper()
	var card int64
	if err := tx.QueryRow(`INSERT INTO dream_cards(account_id,format,members,kind,status,prompt,reason,created_at,decided_at,source,subject)
		VALUES (?1,'pair',?2,'image',?3,'reef','x',0,iif(?3='decided',?4,NULL),'comparison',?5) RETURNING id`,
		account, max(2, len(sides)), status, time.Now().UnixMilli()-age, subject).Scan(&card); err != nil {
		t.Fatal(err)
	}
	for _, vector := range sides {
		media := MediaRow(t, tx, account, vector)
		var job int64
		if err := tx.QueryRow(`INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
			VALUES (?,'image','a','{}','done',0,0) RETURNING id`, account).Scan(&job); err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec("UPDATE media SET job_id=? WHERE id=?", job, media); err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec("INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", card, job); err != nil {
			t.Fatal(err)
		}
	}
	return card
}

// MediaRow adds a staged result, with its vector where it has one.
func MediaRow(t *testing.T, tx *sql.Tx, account int64, vector []float32) int64 {
	t.Helper()
	var id int64
	if err := tx.QueryRow(`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,hidden)
		VALUES (?,'image','x',1,1,0,'image/png','reef','a',0,1) RETURNING id`, account).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if vector != nil {
		raw := make([]byte, 4*len(vector))
		for i, v := range vector {
			binary.LittleEndian.PutUint32(raw[4*i:], math.Float32bits(v))
		}
		if _, err := tx.Exec("INSERT INTO media_vectors VALUES (?,?,'e',?)", id, account, raw); err != nil {
			t.Fatal(err)
		}
	}
	return id
}

func Seeded() *rand.Rand { return rand.New(rand.NewPCG(1, 2)) }
