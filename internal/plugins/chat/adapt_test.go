package chat_test

import (
	"database/sql"
	"fmt"
	"maps"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// A chat's prompts are adapted only for models whose guide they weren't written to: the one the chat is
// told of.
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
		"off":           {map[string]any{"prompt": pictures[0], "models": both, "enhance": "off"}, map[string]string{radiancefake.ImageModel: "", radiancefake.InpaintModel: ""}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s := &script{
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

// A chat's first clip, whose prompt Chat writes without the video model's guide, is adapted to it as it runs, and
// again when the person runs its call again. The next one is written to the guide.
func TestAFirstClipIsAdaptedToItsGuide(t *testing.T) {
	t.Parallel()
	var systems []string
	s := &script{}
	s.reply = func(_ int, sent []said, st *stream) {
		s.mu.Lock()
		defer s.mu.Unlock()
		if sent[len(sent)-1].Role == "tool" {
			st.text("Queued.")
			return
		}
		systems = append(systems, sent[0].Content)
		st.call(fmt.Sprint("clip", len(systems)), generateArgs(map[string]any{"prompt": pictures[len(systems)], "kind": "video"}))
		st.end()
	}
	f := guidedStudio(t, s)
	apitest.Exec(t, f, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES (0,'guides',?1,?1,'',json_object('instruction','Write beats.'),0,1)
		ON CONFLICT DO UPDATE SET data=excluded.data`, radiancefake.VideoModel)
	apitest.Request(t, f, "PATCH", "/api/preferences", fmt.Sprintf(`{"videoModel":%q}`, radiancefake.VideoModel), nil, 200).Body.Close()
	path := ask(t, f)
	settled(t, f, path)
	apitest.Request(t, f, "POST", path+"/calls/clip1/run", `{}`, nil, 202).Body.Close()
	settled(t, f, path)
	apitest.Request(t, f, "POST", path+"/messages", `{"content":"Another"}`, nil, 202).Body.Close()
	settled(t, f, path)
	var got []string
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(t.Context(), "SELECT kind||' '||enhance FROM jobs ORDER BY id")
		if err != nil {
			return err
		}
		got, err = database.Collect(rows, func(rows *sql.Rows) (job string, err error) { return job, rows.Scan(&job) })
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if want := []string{"video guides", "video guides", "video "}; !slices.Equal(got, want) {
		t.Errorf("queued %q, want %q", got, want)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, system := range systems {
		if strings.Contains(system, "Write beats.") != (i > 0) || !strings.Contains(system, motion.Alive) {
			t.Errorf("reply %d was briefed %q", i, system)
		}
	}
}
