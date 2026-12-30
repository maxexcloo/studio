package generate

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// A comparison's results load the LoRAs its sides name, and one whose side Radiance would refuse
// the LoRA isn't made rather than run without it.
func TestComparisonSidesKeepTheLoRAsTheyName(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, radiance.New(upstream.URL, "fixture")), Radiance: radiance.New(upstream.URL, "fixture")})
	families := map[string]string{radiancefake.ImageModel: "fixture"}
	made := func(inputs string) ([]jobs.Job, error) {
		c := wire.Card{Kind: "image", Provider: provenance.ProviderRadiance, Members: 2, Source: "comparison", Prompt: "a gum tree", Inputs: json.RawMessage(inputs)}
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source,inputs)
				VALUES (?,'pair','image','pending','a gum tree','fixture',0,'comparison',?) RETURNING id`, a.ID, inputs).Scan(&c.ID)
		}); err != nil {
			t.Fatal(err)
		}
		return s.MakeJobs(ctx, a, c, []string{radiancefake.ImageModel}, families, nil, 0, learn.Leaning{})
	}
	jobsFor := func(name string) ([]jobs.Job, error) {
		return made(fmt.Sprintf(`{"sides":[{"label":"With","model":%q,"params":{"loras":[{"name":%q,"weight":0.8}]}},{"label":"Without","model":%[1]q,"params":{}}]}`,
			radiancefake.ImageModel, name))
	}
	jobs, err := jobsFor(radiancefake.Adapter)
	if err != nil || len(jobs) != 2 || !requests.Carries(jobs[0].Request, []string{radiancefake.Adapter}) || requests.Carries(jobs[1].Request, []string{radiancefake.Adapter}) {
		t.Fatalf("the sides should run with and without the LoRA: %+v, %v", jobs, err)
	}
	if _, err := jobsFor("another-base"); !errors.Is(err, ErrLoRAs) {
		t.Fatalf("a comparison losing its LoRA should not be made: %v", err)
	}
	same := fmt.Sprintf(`{"sides":[{"label":"0.8","model":%q,"params":{"loras":[{"name":%q,"weight":0.8}]}},{"label":"0.8","model":%[1]q,"params":{"loras":[{"name":%[2]q,"weight":0.8}]}}]}`,
		radiancefake.ImageModel, radiancefake.Adapter)
	if _, err := made(same); !errors.Is(err, ErrSame) {
		t.Fatalf("a comparison whose sides would run the same request should not be made: %v", err)
	}
}
