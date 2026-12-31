package httpapi_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// Running an item again keeps what its own request set aside for its own prompt, and a revised prompt says so
// for itself.
func TestReuseKeepsWhatARequestSetAside(t *testing.T) {
	t.Parallel()
	const phrase, other = "eye-level camera", "film grain"
	f, tools := everyTool(t)
	account, err := f.DB.Accounts.Account(t.Context(), "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	item := apitest.MadeImage(t, f, apitest.Stream(t, f, ""))
	apitest.Exec(t, f, `UPDATE jobs SET set_aside='["`+phrase+`"]'`)
	apitest.Exec(t, f, `INSERT OR REPLACE INTO taste_profiles VALUES (1,'{"likes":{"text":"","refs":[{"kind":"words","id":"`+phrase+`","always":true},{"kind":"words","id":"`+other+`","always":true}]},"dislikes":{"text":"","refs":[]},"areas":["dream"]}')`)
	ctx := jobrequest.WithOrigin(t.Context(), provenance.Origin{Kind: "chat", Ref: "c"}, "c:1")
	for name, c := range map[string]struct{ arguments, refused, kept string }{
		"its own prompt":                  {`{"ids":[%d]}`, "", `["` + phrase + `"]`},
		"its own prompt, with one more":   {`{"ids":[%d],"set_aside":["film grain"]}`, "", `["` + other + `","` + phrase + `"]`},
		"a revised prompt":                {`{"ids":[%d],"prompt":"A quiet street, film grain"}`, phrase, ""},
		"a revised prompt that says so":   {`{"ids":[%d],"prompt":"A quiet street, film grain","set_aside":["eye-level camera","nothing of theirs"]}`, "", `["` + phrase + `"]`},
		"a revised prompt without either": {`{"ids":[%d],"prompt":"A quiet street","set_aside":["eye-level camera"]}`, other, ""},
	} {
		var before int64
		last := func(column string, into any) {
			t.Helper()
			if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
				return tx.QueryRow("SELECT " + column + " FROM jobs ORDER BY id DESC LIMIT 1").Scan(into)
			}); err != nil {
				t.Fatal(err)
			}
		}
		last("id", &before)
		_, err := tools["reuse"].Call(ctx, account, json.RawMessage(fmt.Sprintf(c.arguments, item)))
		if c.refused != "" {
			if err == nil || !strings.Contains(err.Error(), c.refused) || !strings.Contains(err.Error(), "always includes") {
				t.Errorf("%s: %v, want a refusal over %s", name, err, c.refused)
			}
			continue
		}
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		var id int64
		var kept string
		if last("id", &id); id <= before {
			t.Errorf("%s queued nothing", name)
		}
		if last("set_aside", &kept); kept != c.kept {
			t.Errorf("%s set aside %s, want %s", name, kept, c.kept)
		}
	}
}
