package store

import (
	"database/sql"
	"path/filepath"
	"testing"
)

func TestPromptTitle(t *testing.T) {
	t.Parallel()
	for prompt, want := range map[string]string{
		"a photo of a red fox crossing a snowy field at dawn, soft light":                          "Red Fox Crossing a Snowy Field",
		"score_9, score_8_up, masterpiece, (lighthouse on a cliff:1.2), stormy sea <lora:sea:0.8>": "Lighthouse on a Cliff",
		"For the target video, at 0.00 seconds, <Picture 1> (from [Shot 1]) is fully referenced.\n\n" +
			"integrated_multimodal_description: [Shot 1] Hyper-realistic 3D CG cosmic rendering, deep blacks. <Picture 1> shows a black hole.": "Hyper-Realistic 3D CG Cosmic Rendering",
		// A prompt that opens with its style is titled by what follows it.
		"Live-action vertical footage with fine film grain of a young woman walking along a windy beach": "Young Woman Walking Along a Windy Beach",
		"Live-action vertical footage with fine film grain. An old fisherman mends a net on the pier":    "Old Fisherman Mends a Net",
		"Candid 35mm flash photograph with fine grain, natural colour, two friends laughing in a diner":  "Two Friends Laughing in a Diner",
		"Candid 35mm flash photograph with fine grain and soft contrast":                                 "",
		// A long one stops where a phrase does.
		"tall slim elegant woman wearing long flowing embroidered dress": "Tall Slim Elegant Woman",
		"a photo with a bowl of fruit":                                   "Photo with a Bowl of Fruit",
		"<Picture 1> turns its head":                                     "",
		"masterpiece, best quality":                                      "",
	} {
		if got := promptTitle(prompt); got != want {
			t.Errorf("promptTitle(%q) = %q, want %q", prompt, got, want)
		}
	}
}

func TestEveryItemHasATitle(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := openTest(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.SignIn(ctx, "local", "Studio", true)
	if err != nil {
		t.Fatal(err)
	}
	insert := func(m Media) Media {
		t.Helper()
		m.AccountID, m.MIME = a.ID, "image/png"
		if err := db.Write(ctx, func(tx *sql.Tx) error { return insertMedia(ctx, tx, &m) }); err != nil {
			t.Fatal(err)
		}
		return m
	}
	imported := insert(Media{Path: "a", Kind: "video", Origin: "civitai", Prompt: "a lighthouse on a cliff, stormy sea"})
	pasted := insert(Media{Path: "b", Kind: "image", Origin: "upload"})
	named := insert(Media{Path: "c", Kind: "image", Prompt: "a lighthouse", Title: "Harbour Light"})
	if imported.Title != "Lighthouse on a Cliff" || pasted.Title != "Uploaded Image" || named.Title != "Harbour Light" {
		t.Fatalf("titles on saving: %q, %q, %q", imported.Title, pasted.Title, named.Title)
	}
	// A written title replaces a placeholder, never one the item came with.
	outline := Description{Title: "Lighthouse in a Storm", Caption: "A lighthouse.", Tags: []string{}}
	if saved, err := db.Outline(ctx, imported.ID, outline); err != nil || saved.Title != "Lighthouse in a Storm" {
		t.Fatalf("outlined placeholder: %q, %v", saved.Title, err)
	}
	if saved, err := db.Outline(ctx, named.ID, outline); err != nil || saved.Title != "Harbour Light" {
		t.Fatalf("outlined named item: %q, %v", saved.Title, err)
	}
	if saved, err := db.Describe(ctx, pasted.ID, "1", Description{Title: "Harbour at Night", Tags: []string{}}); err != nil || saved.Title != "Harbour at Night" {
		t.Fatalf("described placeholder: %q, %v", saved.Title, err)
	}
	// Dream's title for a result stands until its own is written.
	dreamt := insert(Media{Path: "d", Kind: "image", Origin: "dream", Title: "Harbour Light"})
	if saved, err := db.Describe(ctx, dreamt.ID, "1", Description{Title: "boats at the quay", Tags: []string{}}); err != nil || dreamt.Title != "Harbour Light" || saved.Title != "Boats at the Quay" {
		t.Fatalf("a dreamt item: %q then %q, %v", dreamt.Title, saved.Title, err)
	}
	// Items saved before titles were given get one when Studio starts.
	if _, err := db.write.ExecContext(ctx, "UPDATE media SET title = '', title_auto = 1 WHERE id = ?", imported.ID); err != nil {
		t.Fatal(err)
	}
	if err := db.titleUntitled(ctx); err != nil {
		t.Fatal(err)
	}
	if got, err := db.Media(ctx, a.ID, imported.ID); err != nil || got.Title != "Lighthouse on a Cliff" {
		t.Fatalf("filled title: %q, %v", got.Title, err)
	}
}

func TestWrittenTitlesTurnTitleCase(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := openTest(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.SignIn(ctx, "local", "Studio", true)
	if err != nil {
		t.Fatal(err)
	}
	titles := []struct {
		title, want string
		auto        bool
		parent      int
	}{
		{"Red fox by a stone wall", "Red Fox by a Stone Wall", true, 0},
		// A clip took its picture's written title.
		{"Red fox by a stone wall", "Red Fox by a Stone Wall", false, 1},
		// A person typed this one, which its clip took.
		{"my best fox", "my best fox", false, 1},
		{"my best fox", "my best fox", false, 3},
	}
	var ids []int64
	for _, item := range titles {
		m := Media{AccountID: a.ID, Path: "x", Kind: "image", MIME: "image/png", Title: item.title}
		if item.parent > 0 {
			m.ParentID = &ids[item.parent-1]
		}
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			if err := insertMedia(ctx, tx, &m); err != nil {
				return err
			}
			_, err := tx.ExecContext(ctx, "UPDATE media SET title_auto = ? WHERE id = ?", item.auto, m.ID)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, m.ID)
	}
	if err := db.titleCased(ctx); err != nil {
		t.Fatal(err)
	}
	for i, item := range titles {
		if got, err := db.Media(ctx, a.ID, ids[i]); err != nil || got.Title != item.want {
			t.Errorf("title %d = %q, want %q: %v", i+1, got.Title, item.want, err)
		}
	}
}
