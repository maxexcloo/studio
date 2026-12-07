package store

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"testing"
)

func TestMediaFallbackReadsMessageOrLegacyModel(t *testing.T) {
	for params, want := range map[string]string{
		`{"fallbackFrom":{"model":"grok-imagine-image","reason":"quota","message":"Cloud limit reached, ran locally on qwen-image"}}`: "Cloud limit reached, ran locally on qwen-image",
		`{"fallbackFrom":{"provider":"xai","model":"grok-imagine-image","reason":"Content moderated"}}`:                               "Ran locally instead of grok-imagine-image: Content moderated",
		`{"fallbackFrom":{"model":"grok-imagine-video"}}`:                                                                             "Ran locally instead of grok-imagine-video",
		`{"seed":7}`:             "",
		`{"fallbackFrom":"odd"}`: "",
	} {
		if got := fallback([]byte(params)); got != want {
			t.Errorf("%s: got %q, want %q", params, got, want)
		}
	}
}

func TestDerivedListsTheAccountsResultsThatTookAnItemAsAReference(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	owner, err := db.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	other, err := db.SignIn(ctx, "other", "Other", false)
	if err != nil {
		t.Fatal(err)
	}
	add := func(account int64, params string, parent *int64) int64 {
		t.Helper()
		item := Media{AccountID: account, Kind: "image", Path: "a.png", MIME: "image/png", Params: []byte(params), ParentID: parent}
		if err := db.Write(ctx, func(tx *sql.Tx) error { return insertMedia(ctx, tx, &item) }); err != nil {
			t.Fatal(err)
		}
		return item.ID
	}
	source := add(owner.ID, `{}`, nil)
	refs := fmt.Sprintf(`{"referenceIds":[7,%d]}`, source)
	derived := add(owner.ID, refs, nil)
	add(owner.ID, refs, &source) // an edit of it, so one of its versions
	add(other.ID, refs, nil)     // another account's
	add(owner.ID, `{"referenceIds":[7]}`, nil)
	got, err := db.Derived(ctx, owner.ID, source)
	if err != nil || len(got) != 1 || got[0].ID != derived {
		t.Fatalf("derived results of %d: %+v %v", source, got, err)
	}
}
