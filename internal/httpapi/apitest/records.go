package apitest

import (
	"bufio"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// FixtureItem is a gallery item for AddItems.
type FixtureItem struct {
	Kind, Prompt, Set, Params string
	Width, Height             int
	Created                   int64
}

// AddItems adds items to account 1's gallery and returns their IDs.
func AddItems(t *testing.T, f Fixture, listed []FixtureItem) []int64 {
	t.Helper()
	var ids []int64
	for i, item := range listed {
		record := items.Media{AccountID: 1, Kind: item.Kind, MIME: item.Kind + "/png", Prompt: item.Prompt, Model: "fixture",
			SetID: NamedSet(t, f, 1, item.Set), Verdict: "neutral", Settings: provenance.SettingsOf([]byte(item.Params), nil, nil), Width: item.Width, Height: item.Height, CreatedAt: item.Created}
		key := fmt.Sprintf("finding-%d", i)
		created, err := f.Files.Ingest(t.Context(), key, media.Input{Record: record, Body: io.NopCloser(strings.NewReader("fixture media " + key))})
		if err != nil {
			t.Fatal(err)
		}
		Exec(t, f, "UPDATE media SET created_at=? WHERE id=?", item.Created, created.ID)
		ids = append(ids, created.ID)
	}
	return ids
}

// NamedSet is an account's set of that name, or none for an empty name.
func NamedSet(t *testing.T, f Fixture, account int64, name string) *int64 {
	t.Helper()
	if name == "" {
		return nil
	}
	id, err := f.DB.Items.NamedSet(t.Context(), account, "composer", name)
	if err != nil {
		t.Fatal(err)
	}
	return &id
}

// SetName reads the origin and name of an item's set.
func SetName(t *testing.T, f Fixture, set *int64) string {
	t.Helper()
	if set == nil {
		return ""
	}
	var origin, ref string
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT origin, origin_ref FROM sets WHERE id = ?", *set).Scan(&origin, &ref)
	}); err != nil {
		t.Fatal(err)
	}
	return origin + ":" + ref
}

// References lists the pictures saved as references, whoever saved them.
func References(t *testing.T, f Fixture) (ids []int64) {
	t.Helper()
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(t.Context(), "SELECT media_id FROM reference_assets ORDER BY media_id")
		if err != nil {
			return err
		}
		ids, err = database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return ids
}

// Exec runs query on f's store.
func Exec(t *testing.T, f Fixture, query string, args ...any) {
	t.Helper()
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), query, args...)
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

// IDs lists the IDs of the items a gallery page at path holds.
func IDs(t *testing.T, f Fixture, path string) []int64 {
	t.Helper()
	page := ReadJSON[Pages[items.Media]](t, Request(t, f, "GET", path, "", nil, 200))
	out := []int64{}
	for _, item := range page.Items {
		out = append(out, item.ID)
	}
	return out
}

// RequestOf reads a job's request parameters.
func RequestOf(t *testing.T, f Fixture, id int64) map[string]json.RawMessage {
	t.Helper()
	job, err := f.DB.Jobs.JobRequest(t.Context(), 1, id)
	if err != nil {
		t.Fatal(err)
	}
	var params map[string]json.RawMessage
	if err := json.Unmarshal(job.Request, &params); err != nil {
		t.Fatal(err)
	}
	return params
}

// ReferencesOf reads the gallery images a job sends with its request.
func ReferencesOf(t *testing.T, f Fixture, id int64) []provenance.Reference {
	t.Helper()
	job, err := f.DB.Jobs.JobRequest(t.Context(), 1, id)
	if err != nil {
		t.Fatal(err)
	}
	return job.References
}

// MadeImage runs an image job on the fake Radiance and returns its 64×48 result.
func MadeImage(t *testing.T, f Fixture, events *bufio.Reader) int64 {
	t.Helper()
	Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree"}}`, nil, 202).Body.Close()
	return DoneResult(t, events)
}

// DoneResult is the one item of the next job to finish.
func DoneResult(t *testing.T, events *bufio.Reader) int64 {
	t.Helper()
	var done jobs.Job
	if err := json.Unmarshal(EventOf(t, events, "job.done").Data, &done); err != nil || len(done.Results) != 1 {
		t.Fatalf("job result: %+v %v", done, err)
	}
	return done.Results[0].ID
}
