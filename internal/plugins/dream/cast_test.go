package dream

import (
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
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

func castCharacter(t *testing.T, db *store.Store, account int64, c store.Character) store.Character {
	t.Helper()
	saved, err := db.SaveCharacter(t.Context(), account, c)
	if err != nil {
		t.Fatal(err)
	}
	return saved
}

func TestProjectKeepsItsCastThroughEditsAndDeletion(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	other, err := db.SignIn(ctx, "fixture-other", "Other", false)
	if err != nil {
		t.Fatal(err)
	}
	s := &service{Store: db, Taste: tasted(db, nil), scheduler: newScheduler(), Publish: func(int64, string, any) error { return nil }}
	mara := castCharacter(t, db, a.ID, store.Character{Name: "Mara", Appearance: "a tall sailor with a grey braid"})
	theirs := castCharacter(t, db, other.ID, store.Character{Name: "Tom", Appearance: "a baker with round glasses"})
	in := projectInput{Name: "Reef", Enabled: true, Brief: brief{Description: "a moonlit reef"}, Cast: cast{Characters: []int64{mara.ID}}}
	p, err := s.createProject(ctx, a, in)
	if err != nil || !slices.Equal(p.Cast.Characters, []int64{mara.ID}) {
		t.Fatalf("a project should keep its cast: %+v, %v", p.Cast, err)
	}
	for _, id := range []int64{theirs.ID, 999} {
		refused := p.input()
		refused.Version, refused.Cast.Characters = p.Version, []int64{mara.ID, id}
		if _, err := s.editProject(ctx, a, projectEdit{named{p.ID}, refused}); !errors.Is(err, errCharacter) {
			t.Fatalf("character %d isn't the account's: %v", id, err)
		}
	}
	lines := func() (out []string) {
		t.Helper()
		if err := db.Read(ctx, func(tx *sql.Tx) (err error) { out, err = castLines(ctx, tx, a.ID, p.Cast); return err }); err != nil {
			t.Fatal(err)
		}
		return out
	}
	mara.Appearance = "a tall sailor with a red braid"
	castCharacter(t, db, a.ID, mara)
	if got := lines(); len(got) != 2 || got[1] != "Mara: a tall sailor with a red braid" {
		t.Fatalf("a changed character should read as they are now: %q", got)
	}

	// Deleted, the character is no one, and the project still saves; their ID never names another.
	if err := db.DeleteCharacter(ctx, a.ID, mara.ID); err != nil {
		t.Fatal(err)
	}
	if next := castCharacter(t, db, a.ID, store.Character{Name: "Ines", Appearance: "a potter"}); next.ID == mara.ID {
		t.Fatal("a new character took a deleted one's ID")
	}
	if got := lines(); len(got) != 0 {
		t.Fatalf("a deleted character should be no one: %q", got)
	}
	updated, err := s.projectAction(ctx, a, json.RawMessage(`{"id":1,"version":1,"favoured":true}`), []string{"update"})
	if err != nil {
		t.Fatal(err)
	}
	if p = updated.(project); !p.Favoured || !slices.Equal(p.Cast.Characters, []int64{mara.ID}) {
		t.Fatalf("a chat's edit should keep the cast it leaves out: %+v", p)
	}
	cleared := p.input()
	cleared.Version, cleared.Cast = p.Version, cast{}
	if p, err = s.editProject(ctx, a, projectEdit{named{p.ID}, cleared}); err != nil || len(p.Cast.Characters) != 0 {
		t.Fatalf("the cast should clear: %+v, %v", p.Cast, err)
	}
	history, err := s.projectChanges(ctx, a, named{p.ID})
	if err != nil || !slices.Equal(history.Changes[0].Fields, []string{"cast"}) || !slices.Equal(history.Changes[1].Fields, []string{"favoured"}) {
		t.Fatalf("the history should name the cast's change alone: %+v, %v", history, err)
	}
	if p, err = s.undoProject(ctx, a, named{p.ID}); err != nil || !slices.Equal(p.Cast.Characters, []int64{mara.ID}) {
		t.Fatalf("undo should bring the cast back: %+v, %v", p.Cast, err)
	}
	if _, err := s.project(ctx, other, named{p.ID}); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("another account shouldn't read the project: %v", err)
	}
}

func TestProjectIdeasShowItsCharacters(t *testing.T) {
	t.Parallel()
	s, a, sent := fakeChat(t, "resident", `{"prompt":"At the tiller, a tall sailor with a grey braid laughs into the spray.","characters":["mara"]}`)
	mara := store.Character{ID: 7, Name: "Mara", Appearance: "a tall sailor with a grey braid"}
	w := writing{template: "a reef", kind: "image", model: "m", project: &project{Name: "Reef", Brief: brief{Description: "a moonlit reef"}},
		characters: []store.Character{mara, {ID: 8, Name: "Ines", Appearance: "a potter"}}, avoided: []string{"braid"},
		// Sharing a character's looks with an earlier idea repeats nothing.
		recent: []string{"A tall sailor with a grey braid mends a net on the quay."}}
	c := card{Prompt: w.template, Inputs: json.RawMessage(`{}`)}
	if err := s.writeIdea(t.Context(), a, &c, w); err != nil {
		t.Fatal("the idea should be written")
	}
	for _, want := range []string{"Mara: a tall sailor with a grey braid", "Ines: a potter"} {
		if !strings.Contains((*sent)[0], want) {
			t.Errorf("the writer should be given %q: %s", want, (*sent)[0])
		}
	}
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if !slices.Equal(in.Characters, []int64{7}) || len(*sent) != 1 {
		t.Fatalf("the card should keep who it shows: %v after %d calls", in.Characters, len(*sent))
	}
	w.project, w.characters, w.look = nil, nil, look{}
	if strings.Contains(w.messages(store.Account{}, "")[1].Content, `"characters"`) {
		t.Error("an idea without a cast should be asked for no characters")
	}
}

func TestProjectIdeasKeepWhatTheBriefNames(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	s := &service{Store: db, Taste: tasted(db, nil)}
	for description, own := range map[string]struct{ place, activity bool }{
		"Divers mending gear in an old harbor": {true, true}, "Divers mending gear": {false, true}, "Divers in an old harbor": {true, false}, "Divers": {},
	} {
		w := writing{kind: "image", project: &project{ID: 1, Name: "Reef", Brief: brief{Description: description}}}
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			return builder{s: s, tx: tx, ctx: ctx, account: a, kind: "image", rng: seeded()}.history(&w)
		}); err != nil || (w.look.Setting == "") != own.place || (w.look.Action == "") != own.activity {
			t.Errorf("%q drew %q and %q: %v", description, w.look.Setting, w.look.Action, err)
		}
	}
}

func TestCastPicturesJoinJobsWithinTheModelsLimit(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	s := &service{Store: db, Taste: tasted(db, nil)}
	face, sheet, second := castPicture(t, db, a.ID), castPicture(t, db, a.ID), castPicture(t, db, a.ID)
	mara := castCharacter(t, db, a.ID, store.Character{Name: "Mara", Appearance: "a sailor", Face: face, Turnaround: sheet})
	ines := castCharacter(t, db, a.ID, store.Character{Name: "Ines", Appearance: "a potter", Face: second})
	raw, _ := json.Marshal(inputs{Model: "m", Characters: []int64{mara.ID, ines.ID}})
	for _, test := range []struct {
		name, kind string
		card       queue.Capabilities
		want       []int64
	}{
		{"text only", "image", queue.Capabilities{Kind: "image", DefaultSize: "1024x1024"}, nil},
		{"two references", "image", queue.Capabilities{Kind: "image", Edit: true, References: 2, DefaultSize: "1024x1024"}, []int64{second, face}},
		{"four references", "image", queue.Capabilities{Kind: "image", Edit: true, References: 4, DefaultSize: "1024x1024"}, []int64{second, face, sheet}},
		// A clip's one start picture is no reference.
		{"start frame", "video", queue.Capabilities{Kind: "video", References: 1, StartFrame: true}, nil},
		{"video references", "video", queue.Capabilities{Kind: "video", VideoReferences: 1}, []int64{second}},
	} {
		var id int64
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source,inputs)
				VALUES (?,'single',?,'pending','a reef','fixture',0,'project',?) RETURNING id`, a.ID, test.kind, string(raw)).Scan(&id)
		}); err != nil {
			t.Fatal(err)
		}
		jobs, err := s.makeJobs(ctx, a, card{ID: id, Kind: test.kind, Provider: store.ProviderRadiance, Members: 1, Source: "project", Prompt: "a reef", Inputs: raw},
			[]string{"m"}, nil, map[string]queue.Capabilities{"m": test.card}, 5, leaning{})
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

func TestReviewersReadTheCast(t *testing.T) {
	t.Parallel()
	b := brief{Description: "a moonlit reef", cast: []string{"Mara: a sailor"}}
	if got := qualityCheck("a reef", &b, false); !strings.Contains(got, "Mara: a sailor") {
		t.Errorf("the reviewer should know the cast:\n%s", got)
	}
	if raw, _ := json.Marshal(b); strings.Contains(string(raw), "Mara") {
		t.Errorf("a brief should keep no copy of its cast: %s", raw)
	}
}

// A character Dream can't make is dropped, but one from Taste's old cast is tried on three days.
func TestACharacterDreamCannotMakeIsGivenUp(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	s := &service{Store: db, scheduler: newScheduler(), Publish: func(int64, string, any) error { return nil }}
	for character, want := range map[string][]string{`{}`: {"withdrawn"}, `{"words":"an old diver"}`: {"pending", "pending", "withdrawn"}} {
		var id int64
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,members,source,kind,status,prompt,reason,created_at,inputs)
				VALUES (?,'set',6,'character','image','generating','','',0,json_object('character',json(?))) RETURNING id`, a.ID, character).Scan(&id)
		}); err != nil {
			t.Fatal(err)
		}
		for i, status := range want {
			if err := s.giveUpCharacter(ctx, a.ID, id, time.UnixMilli(5)); err != nil {
				t.Fatal(err)
			}
			var got string
			var tried int64
			if err := db.Read(ctx, func(tx *sql.Tx) error {
				return tx.QueryRowContext(ctx, "SELECT status,inputs->>'$.character.tried' FROM dream_cards WHERE id=?", id).Scan(&got, &tried)
			}); err != nil || got != status || tried != 5 {
				t.Fatalf("%s after failure %d is %s, tried %d, want %s: %v", character, i+1, got, tried, status, err)
			}
		}
	}
}

func TestACharacterStatesAnAdultsAge(t *testing.T) {
	t.Parallel()
	for appearance, want := range map[string]bool{
		"a sailor, 34 years old": true, "a sailor in her early thirties": true, "a sailor": false,
		"a dancer in a dress from the twenties": false, "a singer popular in the twenties": false,
		"a teenager in her twenties": false, "a 17-year-old sailor": false,
	} {
		if got := adult(appearance); got != want {
			t.Errorf("%q is an adult: %v", appearance, got)
		}
	}
}
