package dream_test

import (
	"bytes"
	"database/sql"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/store/characters"
)

type characterCard struct {
	ID        int64
	Source    string
	Character characters.Character
}

func characterCards(t *testing.T, f apitest.Fixture) []characterCard {
	t.Helper()
	return apitest.ReadJSON[struct{ Cards []characterCard }](t, apitest.Request(t, f, "GET", dreamAPI+"/cards?source=characters", "", nil, 200)).Cards
}

func savedCharacters(t *testing.T, f apitest.Fixture) []characters.Character {
	t.Helper()
	return apitest.ReadJSON[[]characters.Character](t, apitest.Request(t, f, "GET", "/api/characters", "", nil, 200))
}

func characterRows(t *testing.T, f apitest.Fixture) (n int) {
	t.Helper()
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT count(*) FROM dream_cards WHERE source='character'").Scan(&n)
	}); err != nil {
		t.Fatal(err)
	}
	return n
}

// characterStudio runs Dream until it has a character to judge, whom the writer answers with replies in turn.
func characterStudio(t *testing.T, prepare func(apitest.Fixture), replies ...string) (apitest.Fixture, characterCard) {
	t.Helper()
	asked := make(chan string, 10)
	for _, reply := range replies {
		asked <- reply
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			dreamModels(w)
		case "/v1/images/generations":
			dreamImage(w)
		case "/v1/chat/completions":
			body, _ := io.ReadAll(r.Body)
			if bytes.Contains(body, []byte("Write a character: ")) {
				apitest.ChatReply(w, <-asked)
				return
			}
			r.Body = io.NopCloser(bytes.NewReader(body))
			dreamWriter(w, r)
		case "/v1/embeddings":
			dreamEmbeddings(w, r)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(upstream.Close)
	f := dreamFixture(t, upstream.URL, 60)
	likedImage(t, f)
	prepare(f)
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "PUT", dreamAPI+"/allocation", `{"imageLimit":null,"videoLimit":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", dreamAPI+"/settings", `{"mixNew":0,"mixComparisons":100,"mixExisting":0}`, nil, 200).Body.Close()
	apitest.Request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	for {
		waitDream(t, events, "dream.card", "ready")
		if cards := characterCards(t, f); len(cards) == 1 {
			return f, cards[0]
		}
	}
}

func TestDreamSuggestsACharacterToKeepOrDrop(t *testing.T) {
	t.Parallel()
	// Someone without an adult's age is written again.
	f, c := characterStudio(t, func(apitest.Fixture) {}, `{"name":"Mara","appearance":"A tall sailor with a grey braid"}`,
		`{"name":"Mara","appearance":"A tall sailor, 41 years old, with a grey braid"}`)
	who := c.Character
	if who.Name != "Mara" || !strings.Contains(who.Appearance, "41 years old") || who.ID != 0 ||
		who.Face == 0 || who.Body == 0 || who.Turnaround == 0 || who.Angle == 0 || who.Expressions == 0 || who.Scene == 0 {
		t.Fatalf("the card should hold a whole character: %+v", c)
	}
	gallery := len(galleryIDs(t, f))
	if saved := savedCharacters(t, f); len(saved) != 0 {
		t.Fatalf("nobody should be saved before the card is judged: %+v", saved)
	}
	if lead := apitest.ReadJSON[struct{ Cards []characterCard }](t, apitest.Request(t, f, "GET", dreamAPI+"/cards", "", nil, 200)).Cards; lead[0].ID != c.ID {
		t.Errorf("the character should lead the deck: %+v", lead)
	}
	verdict := fmt.Sprintf("%s/cards/%d/verdict", dreamAPI, c.ID)
	apitest.Request(t, f, "POST", fmt.Sprintf("%s/cards/%d/more", dreamAPI, c.ID), "{}", nil, 409).Body.Close()

	taught := func(want bool) {
		t.Helper()
		var n int
		if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
			return tx.QueryRowContext(t.Context(), "SELECT count(*) FROM taste_asks WHERE source=? AND kind='want'", fmt.Sprint("dream:", c.ID)).Scan(&n)
		}); err != nil || (n > 0) != want {
			t.Errorf("the card taught %d wants, want any: %v (%v)", n, want, err)
		}
	}

	apitest.Request(t, f, "PUT", verdict, `{"action":"like"}`, nil, 204).Body.Close()
	taught(true)
	saved := savedCharacters(t, f)
	if len(saved) != 1 {
		t.Fatalf("a liked character should be saved: %+v", saved)
	}
	who.ID = saved[0].ID
	if saved[0] != who || len(galleryIDs(t, f)) != gallery+6 {
		t.Fatalf("saved %+v, want %+v with their pictures in the gallery", saved[0], who)
	}
	apitest.Request(t, f, "DELETE", verdict, "", nil, 204).Body.Close()
	taught(false)
	if saved := savedCharacters(t, f); len(saved) != 0 || len(galleryIDs(t, f)) != gallery || len(characterCards(t, f)) != 1 {
		t.Fatalf("undo should take them back: %+v", saved)
	}

	apitest.Request(t, f, "PUT", verdict, `{"action":"dislike","reason":"taste"}`, nil, 204).Body.Close()
	if saved := savedCharacters(t, f); len(saved) != 0 || len(characterCards(t, f)) != 0 {
		t.Fatalf("a dislike should drop them: %+v", saved)
	}
	apitest.Request(t, f, "DELETE", verdict, "", nil, 204).Body.Close()

	// Accept teaches as Like does, and Undo takes that back too.
	apitest.Request(t, f, "PUT", verdict, `{"action":"keep"}`, nil, 204).Body.Close()
	taught(true)
	apitest.Request(t, f, "DELETE", verdict, "", nil, 204).Body.Close()
	taught(false)

	// A card saves only the account's own character in its place.
	other, err := f.DB.Accounts.SignIn(t.Context(), "fixture-other", "Other", false)
	if err != nil {
		t.Fatal(err)
	}
	theirs, err := f.DB.Characters.SaveCharacter(t.Context(), other.ID, characters.Character{Name: "Tom", Appearance: "a baker"})
	if err != nil {
		t.Fatal(err)
	}
	apitest.Request(t, f, "PUT", verdict, fmt.Sprintf(`{"action":"keep","characterId":%d}`, theirs.ID), nil, 404).Body.Close()

	// A name already taken gains a number, and undo leaves someone edited since.
	apitest.Request(t, f, "POST", "/api/characters", `{"name":"mara","appearance":"a baker"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "PUT", verdict, `{"action":"keep"}`, nil, 204).Body.Close()
	var second characters.Character
	for _, s := range savedCharacters(t, f) {
		if s.Name == "Mara 2" {
			second = s
		}
	}
	if second.ID == 0 {
		t.Fatal("the second Mara should be saved beside the first")
	}
	apitest.Request(t, f, "PUT", fmt.Sprint("/api/characters/", second.ID), `{"name":"Mara 2","appearance":"a sailor"}`, nil, 200).Body.Close()
	apitest.Request(t, f, "DELETE", verdict, "", nil, 409).Body.Close()
	if n := characterRows(t, f); n != 1 {
		t.Fatalf("Dream started %d characters in a day", n)
	}
}

// Someone from Taste's old cast comes before anyone new, and one who reads as under 18 is dropped.
func TestTheOldCastComesFirst(t *testing.T) {
	t.Parallel()
	f, c := characterStudio(t, func(f apitest.Fixture) {
		for i, words := range []string{"a schoolgirl of 15", "an old diver", "a baker"} {
			apitest.Exec(t, f, `INSERT INTO dream_cards(id,account_id,format,members,source,kind,status,prompt,reason,created_at,inputs)
				VALUES (?,1,'set',6,'character','image','pending',?,'Someone from your Taste cast',?,json_object('character',json_object('words',?)))`, 900+i, words, time.Now().UnixMilli(), words)
		}
	}, `{"name":"Tom","appearance":"An old diver in his late sixties"}`)
	if c.ID != 901 || c.Character.Name != "Tom" {
		t.Fatalf("the diver should come first: %+v", c)
	}
	var young, baker string
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT (SELECT status FROM dream_cards WHERE id=900),(SELECT status FROM dream_cards WHERE id=902)").Scan(&young, &baker)
	}); err != nil || young != "withdrawn" || baker != "pending" {
		t.Fatalf("the schoolgirl is %s and the baker %s: %v", young, baker, err)
	}
}
