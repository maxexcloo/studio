package settings_test

import (
	"encoding/json"
	"fmt"
	"maps"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Every saved LoRA stack becomes a recipe of its LoRAs alone, whatever its name, strengths, LoRAs
// or number, and none takes a recipe's place or another account's.
func TestStacksBecomeRecipes(t *testing.T) {
	ctx := t.Context()
	long := strings.Repeat("é", 55) + "house"
	many := make([]string, 50)
	for i := range many {
		many[i] = fmt.Sprintf(`{"name":"Ink","loras":[{"name":"l%d","strength":1}]}`, i)
		if i > 0 {
			many[i] = strings.Replace(many[i], "Ink", fmt.Sprintf("Set %d", i), 1)
		}
	}
	recipe := func(account int, name string) string {
		return fmt.Sprintf(`INSERT INTO recipes VALUES (%d,'%s','image','flux','{"steps":9,"loras":[{"name":"own","strength":0.5}]}')`, account, name)
	}
	statements := []string{
		`INSERT INTO accounts(id,subject,name) VALUES (1,'a','A'),(2,'b','B'),(3,'c','C'),(4,'d','D')`,
		recipe(1, "Ink"), recipe(1, "Grain 2"), recipe(1, "grain"), recipe(1, long+"a"), recipe(1, long+"b"),
		`INSERT INTO account_preferences VALUES
			(1,'{"chatDraft":"kept","loraStacks":[
				{"name":"INK","loras":[{"name":"deleted","strength":-0.5,"triggers":["wash"]},{"name":"plain"}]},
				{"name":"Grain","loras":[{"name":"grain","strength":0}]},
				{"name":"Ink 2","loras":[{"name":"b","strength":0.25}]},
				{"name":"` + long + `a","loras":[{"name":"c","strength":1}]},
				{"name":"` + long + `b","loras":[{"name":"d","strength":1}]},
				{"name":"It''s Mine","loras":[{"name":"e","strength":null}]}]}'),
			(2,'{"loraStacks":[{"name":"Ink","loras":[{"name":"theirs","strength":1}]}]}'),
			(3,'{"loraStacks":[]}'),
			(4,'{"loraStacks":[` + strings.Join(many, ",") + `]}')`,
	}
	for i := range 100 {
		name := fmt.Sprintf("Recipe %d", i)
		if i == 0 {
			name = "Ink"
		}
		statements = append(statements, recipe(4, name))
	}
	db, err := store.Open(ctx, testsqlite.DatabaseBefore(t, "153", statements...))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	base := strings.Repeat("é", 55) + "h"
	for account, want := range map[int64]map[string]string{
		1: {
			"INK 3":     `{"loras":[{"name":"deleted","strength":-0.5,"triggers":["wash"]},{"name":"plain","strength":1}]}`,
			"Grain 3":   `{"loras":[{"name":"grain","strength":0}]}`,
			"Ink 2":     `{"loras":[{"name":"b","strength":0.25}]}`,
			base + " 2": `{"loras":[{"name":"c","strength":1}]}`,
			base + " 3": `{"loras":[{"name":"d","strength":1}]}`,
			"It's Mine": `{"loras":[{"name":"e","strength":1}]}`,
		},
		2: {"Ink": `{"loras":[{"name":"theirs","strength":1}]}`},
		3: {},
	} {
		saved, err := db.Settings.Recipes(ctx, account)
		if err != nil {
			t.Fatal(err)
		}
		got, whole := map[string]string{}, 0
		for _, r := range saved {
			if r.Model != "" {
				whole++
				continue
			}
			raw, _ := json.Marshal(r.Settings)
			got[r.Name] = string(raw)
			if _, err := db.Settings.SaveRecipe(ctx, account, r); err != nil {
				t.Errorf("%q can't be saved again: %v", r.Name, err)
			}
		}
		if !maps.Equal(got, want) || account == 1 && whole != 5 {
			t.Errorf("account %d has %d recipes and stacks\n%v\nwant\n%v", account, whole, got, want)
		}
	}
	// An account at both old limits keeps everything and can still change what it has.
	full, err := db.Settings.Recipes(ctx, 4)
	if err != nil || len(full) != settings.MaxRecipes {
		t.Fatalf("a full account kept %d: %v", len(full), err)
	}
	if _, err := db.Settings.SaveRecipe(ctx, 4, full[0]); err != nil {
		t.Error(err)
	}
	var value string
	if err := db.ReadDB.QueryRowContext(ctx, "SELECT value FROM account_preferences WHERE account_id=1").Scan(&value); err != nil || value != `{"chatDraft":"kept"}` {
		t.Errorf("preferences are %s: %v", value, err)
	}
	for _, bad := range []settings.Recipe{{Name: "Empty"}, {Name: "No Model", Kind: "image"}, {Name: "No Kind", Model: "flux"}} {
		if _, err := db.Settings.SaveRecipe(ctx, 2, bad); err == nil {
			t.Errorf("saved %+v", bad)
		}
	}
}
