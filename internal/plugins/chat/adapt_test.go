package chat_test

import (
	"database/sql"
	"fmt"
	"maps"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// A chat's prompts are adapted only for models whose guide they weren't written to: the one the chat is
// told of, or for scenes the one their writers read.
func TestChatAdaptsPromptsOnlyForOtherGuides(t *testing.T) {
	t.Parallel()
	both := []string{radiancefake.InpaintModel, radiancefake.ImageModel}
	for name, test := range map[string]struct {
		call map[string]any
		want map[string]string
	}{
		"default": {map[string]any{"prompt": pictures[0]}, map[string]string{radiancefake.ImageModel: ""}},
		"several models": {map[string]any{"prompt": pictures[0], "models": both},
			map[string]string{radiancefake.ImageModel: "", radiancefake.InpaintModel: settings.EnhanceGuides}},
		"another model": {map[string]any{"prompt": pictures[0], "models": both[:1]}, map[string]string{radiancefake.InpaintModel: settings.EnhanceGuides}},
		"scenes": {map[string]any{"prompt": "People at work", "scenes": 1, "models": both},
			map[string]string{radiancefake.ImageModel: settings.EnhanceGuides, radiancefake.InpaintModel: ""}},
		"off": {map[string]any{"prompt": pictures[0], "models": both, "enhance": "off"}, map[string]string{radiancefake.ImageModel: "", radiancefake.InpaintModel: ""}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s := &script{
				scene: func(n int, _ <-chan struct{}) string { return pictures[n] },
				reply: func(round int, _ []said, st *stream) {
					if round > 0 {
						st.text("Queued.")
						return
					}
					st.call("one", generateArgs(test.call))
					st.end()
				},
			}
			f := batchStudio(t, t.TempDir(), s.serve(t))
			for _, kin := range []string{"sdxl", radiancefake.InpaintModel} {
				apitest.Exec(t, f, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES (0,'guides',?1,?1,'',json_object('instruction','Guide for '||?1),0,1)
					ON CONFLICT DO UPDATE SET data=excluded.data`, kin)
			}
			apitest.Request(t, f, "PATCH", "/api/preferences", fmt.Sprintf(`{"imageModel":%q}`, radiancefake.ImageModel), nil, 200).Body.Close()
			settled(t, f, ask(t, f))
			got := map[string]string{}
			if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
				rows, err := tx.QueryContext(t.Context(), "SELECT model,enhance FROM jobs")
				if err != nil {
					return err
				}
				defer rows.Close()
				for rows.Next() {
					var model, enhance string
					if err := rows.Scan(&model, &enhance); err != nil {
						return err
					}
					got[model] = enhance
				}
				return rows.Err()
			}); err != nil {
				t.Fatal(err)
			}
			if !maps.Equal(got, test.want) {
				t.Errorf("queued %q, want %q", got, test.want)
			}
		})
	}
}
