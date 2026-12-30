package generate

import (
	"database/sql"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

func castPicture(t *testing.T, db *store.Store, account int64) (id int64) {
	t.Helper()
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,'image','x',1,1,0,'image/png','','m',0) RETURNING id`, account).Scan(&id)
	}); err != nil {
		t.Fatal(err)
	}
	return id
}

func TestCastPicturesJoinJobsWithinTheModelsLimit(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)})
	face, sheet, second := castPicture(t, db, a.ID), castPicture(t, db, a.ID), castPicture(t, db, a.ID)
	mara := dreamtest.CastCharacter(t, db, a.ID, characters.Character{Name: "Mara", Appearance: "a sailor", Face: face, Turnaround: sheet})
	ines := dreamtest.CastCharacter(t, db, a.ID, characters.Character{Name: "Ines", Appearance: "a potter", Face: second})
	raw, _ := json.Marshal(wire.Inputs{Model: "m", Characters: []int64{mara.ID, ines.ID}})
	for _, test := range []struct {
		name, kind string
		card       capability.Set
		want       []int64
	}{
		{"text only", "image", capability.Set{Kind: "image", DefaultSize: "1024x1024"}, nil},
		{"two references", "image", capability.Set{Kind: "image", Edit: true, References: 2, DefaultSize: "1024x1024"}, []int64{second, face}},
		{"four references", "image", capability.Set{Kind: "image", Edit: true, References: 4, DefaultSize: "1024x1024"}, []int64{second, face, sheet}},
		// A clip's one start picture is no reference.
		{"start frame", "video", capability.Set{Kind: "video", References: 1, StartFrame: true}, nil},
		{"video references", "video", capability.Set{Kind: "video", VideoReferences: 1}, []int64{second}},
	} {
		var id int64
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source,inputs)
				VALUES (?,'single',?,'pending','a reef','fixture',0,'project',?) RETURNING id`, a.ID, test.kind, string(raw)).Scan(&id)
		}); err != nil {
			t.Fatal(err)
		}
		jobs, err := s.MakeJobs(ctx, a, wire.Card{ID: id, Kind: test.kind, Provider: provenance.ProviderRadiance, Members: 1, Source: "project", Prompt: "a reef", Inputs: raw},
			[]string{"m"}, nil, map[string]capability.Set{"m": test.card}, 5, learn.Leaning{})
		if err != nil || len(jobs) != 1 {
			t.Fatalf("%s: %v", test.name, err)
		}
		if shown := slices.Sorted(slices.Values(jobs[0].Characters)); !slices.Equal(shown, []int64{mara.ID, ines.ID}) {
			t.Errorf("%s: shows %v", test.name, shown)
		}
		var got []int64
		for _, ref := range jobs[0].References {
			if ref.Role != "reference" {
				t.Errorf("%s: role %q", test.name, ref.Role)
			}
			got = append(got, ref.ID)
		}
		if !slices.Equal(got, test.want) {
			t.Errorf("%s: references %v, want %v", test.name, got, test.want)
		}
		if sized := strings.Contains(string(jobs[0].Request), `"size":"1024x1024"`); test.kind == "image" && sized != (len(test.want) > 0) {
			t.Errorf("%s: a job with references should name its size: %s", test.name, jobs[0].Request)
		}
	}
}
