package generate

import (
	"cmp"
	"database/sql"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

func TestChangesEditOnAnEditingModelOrRecreateWithTheSeed(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	var source int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		// Dramatic Light, which allows both edit and recreate, is the only change template left to deal.
		if _, err := tx.ExecContext(ctx, "DELETE FROM library_items WHERE kind='styles' AND id LIKE 'change:%' AND id<>'change:relight'"); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict,settings)
			VALUES (?,'image','x',1,1,0,'image/png','a lantern in fog','maker',0,'star','{"seed":42,"size":"832x1216"}') RETURNING id`, a.ID).Scan(&source)
	}); err != nil {
		t.Fatal(err)
	}
	change := func(models []string, cards map[string]capability.Set) (wire.Card, wire.Inputs, writer.Writing) {
		t.Helper()
		var c wire.Card
		var draft writer.Writing
		err := db.Read(ctx, func(tx *sql.Tx) error {
			b := builder{s: New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)}), tx: tx, ctx: ctx, account: a, kind: "image", provider: provenance.ProviderRadiance,
				models: models, cards: cards, steering: taste.Steering{On: true}, draft: &draft, rng: dreamtest.Seeded()}
			var err error
			c, err = b.change()
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		var in wire.Inputs
		_ = json.Unmarshal(c.Inputs, &in)
		return c, in, draft
	}
	c, in, draft := change([]string{"maker", "editor"}, map[string]capability.Set{"editor": {Edit: true}})
	if c.Source != "change" || in.Mode != "edit" || in.Model != "editor" || !slices.Equal(in.References, []int64{source}) ||
		in.Params["size"] != "832x1216" || draft.Change == "" || draft.Source != "a lantern in fog" {
		t.Fatalf("a change should edit the kept image on the editing model: %+v %+v %+v", c, in, draft)
	}
	c, in, _ = change([]string{"maker"}, nil)
	if in.Mode != "recreate" || in.Model != "maker" || len(in.References) != 0 || in.Params["seed"] != 42.0 {
		t.Fatalf("without an editing model, a change should recreate the image on its model with its seed: %+v %+v", c, in)
	}
	if c, _, _ = change([]string{"other"}, nil); c.Prompt != "" {
		t.Fatalf("a change needs an editing model or the image's own: %+v", c)
	}
}

func TestARecreationIsWrittenForItsTemplatesShape(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM library_items WHERE kind='styles' AND id LIKE 'change:%' AND id<>'change:mirror-selfie'"); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict,settings)
			VALUES (?,'image','x',1,1,0,'image/png','a lantern in fog','maker',0,'star','{"seed":42,"size":"1216x832"}')`, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	cards := map[string]capability.Set{"maker": {Kind: "image"}}
	var c wire.Card
	var draft writer.Writing
	if err := db.Read(ctx, func(tx *sql.Tx) (err error) {
		c, err = builder{s: New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)}), tx: tx, ctx: ctx, account: a, kind: "image", provider: provenance.ProviderRadiance,
			models: []string{"maker"}, cards: cards, steering: taste.Steering{On: true}, draft: &draft, rng: dreamtest.Seeded()}.change()
		return err
	}); err != nil {
		t.Fatal(err)
	}
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	size, _ := in.Params["size"].(string)
	if w, h := radiance.Size(size); w == 0 || w >= h || !strings.Contains(draft.Change, "a vertical 9:16 picture") {
		t.Fatalf("the writer should be told the shape made, %q: %q", size, draft.Change)
	}
}

// Revisiting a liked image has its prompt rewritten as a new scene, so Dream doesn't repeat it.
func TestARevisitIsWrittenAsAFreshScene(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	services, a, sent := dreamtest.FakeChat(t, "resident", `{"prompt":"A brass lantern swings from a tram at noon."}`)
	s := New(&core.Service{Services: services})
	s.Core = dreamtest.Tasted(s.Store, nil)
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict)
			VALUES (?,'image','x',1,1,0,'image/png','a brass lantern in fog','maker',0,'star')`, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	var c wire.Card
	var draft writer.Writing
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		c, err = builder{s: s, tx: tx, ctx: ctx, account: a, kind: "image", steering: taste.Steering{On: true}, draft: &draft, rng: dreamtest.Seeded()}.existing()
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if c.Source != "revisit" || draft.Source != "a brass lantern in fog" {
		t.Fatalf("the liked image should be revisited: %+v %+v", c, draft)
	}
	if err := s.writeCard(ctx, a, &c, draft); err != nil {
		t.Fatal(err)
	}
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if c.Prompt != "A brass lantern swings from a tram at noon." || len(in.Ideas) != 1 || len(in.Prompts) != 0 || !strings.Contains((*sent)[0], in.Ideas[0].Prompt) {
		t.Fatalf("the writer should make the prompt anew from an idea: %q %+v, sent %v", c.Prompt, in, *sent)
	}
}

// A series' four pictures each show a moment of their own, within the brief of its project.
func TestASeriesWritesFourMoments(t *testing.T) {
	t.Parallel()
	services, a, sent := dreamtest.FakeChat(t, "resident", `{"prompt":"One."}`, `{"prompt":"Two."}`, `{"prompt":"Three."}`, `{"prompt":"Four."}`, "no")
	s := New(&core.Service{Services: services})
	c := wire.Card{Kind: "image", Source: "series", Members: writer.SeriesLength, Prompt: "a sailor", Inputs: json.RawMessage(`{}`)}
	w := writer.Writing{Kind: "image", Model: "m", Source: "a sailor", Mode: "recreate", Project: &wire.Project{Brief: wire.Brief{Description: "Portraits of sailors"}}}
	if err := s.writeCard(t.Context(), a, &c, w); err != nil {
		t.Fatal(err)
	}
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if !slices.Equal(in.Prompts, []string{"One.", "Two.", "Three.", "Four."}) || len(in.Ideas) != writer.SeriesLength {
		t.Fatalf("each picture should have an idea and prompt of its own: %+v", in)
	}
	for i, idea := range in.Ideas {
		if !strings.Contains((*sent)[i], idea.Prompt) || !strings.Contains((*sent)[i], "Portraits of sailors") {
			t.Errorf("picture %d should be written from its idea within the brief:\n%s", i, (*sent)[i])
		}
		steps := c.History(in, i, items.Media{}, nil, "", "")
		if len(steps) != 3 || steps[1].Step != provenance.StepIdea || steps[1].Prompt != idea.Prompt || steps[2].Prompt != in.Prompts[i] {
			t.Errorf("picture %d's history should hold its idea: %+v", i, steps)
		}
	}
	if err := s.writeCard(t.Context(), a, &c, w); !errors.Is(err, radiance.ErrUnusable) {
		t.Fatalf("a picture the writer can't write should fail the series: %v", err)
	}
}

func TestNewIdeasVaryTheirShapeWithinTaste(t *testing.T) {
	t.Parallel()
	b := builder{kind: "image", provider: provenance.ProviderRadiance, rng: dreamtest.Seeded(), shapes: map[string]requests.Shape{"m": {Width: 1024, Height: 1024}},
		steering: taste.Steering{On: true, Never: taste.Side{Refs: []taste.Ref{{Kind: "shapes", ID: "landscape", Never: true}}}}}
	shapeOf := func() any {
		params := map[string]any{}
		b.aspect("m", params)
		return cmp.Or(params["size"], params["target"])
	}
	seen := map[any]bool{}
	for range 50 {
		seen[shapeOf()] = true
	}
	if !seen[nil] || !seen["832x1248"] || len(seen) != 2 {
		t.Fatalf("new ideas should keep the model's shape or go portrait, never landscape: %v", seen)
	}
	b.provider = provenance.ProviderCloud
	if got := shapeOf(); got != nil {
		t.Fatalf("cloud ideas keep their own shape: %v", got)
	}

	// A clip leans to the orientations Taste learnt the person likes, drawn among their aspects.
	b = builder{kind: "video", provider: provenance.ProviderRadiance, rng: dreamtest.Seeded(), shapes: map[string]requests.Shape{"m": {Width: 1344, Height: 768}},
		steering: taste.Steering{On: true, Shapes: map[string]float64{"portrait": 8.75, "landscape": 1}}}
	counts := map[string]int{}
	for range 1000 {
		params := map[string]any{}
		b.aspect("m", params)
		target, _ := params["target"].(map[string]string)
		counts[cmp.Or(target["aspect_ratio"], "own")]++
	}
	if counts["4:5"]+counts["2:3"]+counts["3:4"]+counts["9:16"] < 750 || counts["9:16"] == 0 || counts["1:1"] > 0 {
		t.Fatalf("clips should be mostly portrait, of each portrait aspect, and never square: %v", counts)
	}

	// A liked orientation draws among its aspects; one never wanted is left out.
	b = builder{kind: "image", provider: provenance.ProviderRadiance, rng: dreamtest.Seeded(), shapes: map[string]requests.Shape{"m": {Width: 1024, Height: 1024}},
		steering: taste.Steering{On: true, Likes: taste.Side{Refs: []taste.Ref{{Kind: "shapes", ID: "landscape"}}},
			Never: taste.Side{Refs: []taste.Ref{{Kind: "shapes", ID: "portrait", Never: true}}}}}
	seen = map[any]bool{}
	for range 200 {
		seen[shapeOf()] = true
	}
	if !seen["1360x768"] || !seen["1248x832"] || !seen["1168x880"] || len(seen) != 4 {
		t.Fatalf("a liked landscape should draw 16:9, 3:2 and 4:3 beside the model's own square, never portrait: %v", seen)
	}
}

func TestNewIdeasTakeTheResolutionTasteLeansTo(t *testing.T) {
	t.Parallel()
	steered := func(kind string, own requests.Shape, limit int, refs ...taste.Ref) map[int]int {
		likes, never := taste.Side{}, taste.Side{}
		for _, r := range refs {
			if r.Never {
				never.Refs = append(never.Refs, r)
			} else {
				likes.Refs = append(likes.Refs, r)
			}
		}
		b := builder{kind: kind, rng: dreamtest.Seeded(), shapes: map[string]requests.Shape{"m": own},
			cards:    map[string]capability.Set{"m": {MaxPixels: limit}},
			steering: taste.Steering{On: true, Likes: likes, Never: never}}
		out := map[int]int{}
		for range 100 {
			out[b.resolution("m", float64(own.Width)/float64(own.Height))]++
		}
		return out
	}
	square := requests.Shape{Width: 1024, Height: 1024}
	if got := steered("image", square, 0); len(got) != 1 || got[1024*1024] != 100 {
		t.Fatalf("without a leaning an idea keeps the model's own pixels: %v", got)
	}
	if got := steered("image", square, 0, taste.Ref{Kind: "resolutions", ID: "1.5k-2k"}); len(got) != 1 || got[4.2e6] != 100 {
		t.Fatalf("a liked 1.5K–2K should be taken where the model offers it: %v", got)
	}
	if got := steered("image", square, 2.2e6, taste.Ref{Kind: "resolutions", ID: "1.5k-2k"}); len(got) != 1 || got[1024*1024] != 100 {
		t.Fatalf("a liked resolution past the model's limit isn't offered: %v", got)
	}
	if got := steered("image", requests.Shape{Width: 1536, Height: 1536}, 0, taste.Ref{Kind: "resolutions", ID: "up-to-1k"}); len(got) != 1 || got[1536*1536] != 100 {
		t.Fatalf("an image model never goes below its own size: %v", got)
	}
	if got := steered("image", square, 0, taste.Ref{Kind: "resolutions", ID: "up-to-1k", Never: true}); got[2.1e6] == 0 || got[4.2e6] == 0 || got[1024*1024] > 0 {
		t.Fatalf("a model's own resolution never wanted should give way to the others it offers: %v", got)
	}
	if got := steered("video", requests.Shape{Width: 1280, Height: 720}, 0, taste.Ref{Kind: "resolutions", ID: "up-to-1k"}); len(got) != 1 || got[0.41e6] != 100 {
		t.Fatalf("a liked Up to 1K should be taken by a 720p video model: %v", got)
	}

	// The resolution sets an image's size at the drawn aspect.
	b := builder{kind: "image", provider: provenance.ProviderRadiance, rng: dreamtest.Seeded(), shapes: map[string]requests.Shape{"m": square},
		steering: taste.Steering{On: true, Likes: taste.Side{Refs: []taste.Ref{{Kind: "resolutions", ID: "1.5k-2k"}}},
			Never: taste.Side{Refs: []taste.Ref{{Kind: "shapes", ID: "landscape", Never: true}, {Kind: "shapes", ID: "portrait", Never: true}}}}}
	params := map[string]any{}
	b.aspect("m", params)
	if params["size"] != "2048x2048" {
		t.Fatalf("a liked 1.5K–2K square should size the idea at 2048x2048: %v", params)
	}
}

func TestNewIdeasTakeTurnsOnCloudModels(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	var steering taste.Steering
	idea := func(count int) (wire.Card, wire.Inputs, writer.Writing) {
		t.Helper()
		var c wire.Card
		var draft writer.Writing
		err := db.Read(ctx, func(tx *sql.Tx) error {
			b := builder{s: New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)}), tx: tx, ctx: ctx, account: a, kind: "image", provider: provenance.ProviderRadiance,
				models: []string{"plain", "editor"}, cloud: []string{"grok-imagine-image"}, count: count, draft: &draft, rng: dreamtest.Seeded(), steering: steering,
				cards: map[string]capability.Set{"editor": {Edit: true, References: 2}}}
			var err error
			c, err = b.idea()
			b.finish(&c)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		var in wire.Inputs
		_ = json.Unmarshal(c.Inputs, &in)
		return c, in, draft
	}
	if c, in, _ := idea(9); c.Provider != provenance.ProviderCloud || in.Model != "grok-imagine-image" || in.Params["size"] != nil {
		t.Fatalf("one new idea in ten should run on a cloud model: %+v %+v", c, in)
	}
	if c, in, _ := idea(0); c.Provider != provenance.ProviderRadiance || in.Model == "grok-imagine-image" {
		t.Fatalf("other ideas stay on Radiance: %+v %+v", c, in)
	}
	steering = taste.Steering{On: true, Likes: taste.Side{Refs: []taste.Ref{{Kind: "traits", ID: "local"}}}}
	if c, _, _ := idea(9); c.Provider == provenance.ProviderCloud {
		t.Fatalf("Taste leaning to local results should keep ideas on Radiance: %+v", c)
	}
	steering = taste.Steering{On: true, Likes: taste.Side{Refs: []taste.Ref{{Kind: "traits", ID: "cloud"}}}}
	cloud := 0
	for count := range 10 {
		if c, _, _ := idea(count); c.Provider == provenance.ProviderCloud {
			cloud++
		}
	}
	if cloud != 3 {
		t.Fatalf("Taste leaning to cloud results should take three turns in ten on a cloud model, took %d", cloud)
	}
}

// A taste idea is made as its basis was, so it looks like what they made: the basis's model, size
// and LoRAs, whatever the mix or the writer would choose.
func TestTasteIdeasKeepTheirBasisModelSizeAndLoRAs(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	var id int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict,settings)
			VALUES (?,'image','a.png',832,1248,0,'image/png','a harbour at dusk','theirs',1,'star',?) RETURNING id`, a.ID,
			`{"size":"832x1248","loras":[{"name":"grain","strength":0.6},{"name":"gone","strength":1}]}`).Scan(&id)
	}); err != nil {
		t.Fatal(err)
	}
	var c wire.Card
	var draft writer.Writing
	err := db.Read(ctx, func(tx *sql.Tx) error {
		// Count 1 is a turn that neither explores nor goes to a cloud model.
		b := builder{s: New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)}), tx: tx, ctx: ctx, account: a, kind: "image", provider: provenance.ProviderRadiance,
			models: []string{"other", "theirs"}, count: 1, draft: &draft, rng: dreamtest.Seeded(), steering: taste.Steering{On: true},
			prompts: []taste.Liked{{ID: id, Prompt: "a harbour at dusk"}}, catalogue: map[string][]string{"theirs": {"grain"}},
			shapes: map[string]requests.Shape{"other": {Width: 1024, Height: 1024}, "theirs": {Width: 1024, Height: 1024}}}
		var err error
		c, err = b.idea()
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if c.Source != "taste" || in.Model != "theirs" || in.Params["size"] != "832x1248" || !slices.Equal(learn.Names(learn.StackOf(in.Params["loras"])), []string{"grain"}) || !draft.Sized {
		t.Fatalf("a taste idea should keep its basis's model, size and installed LoRAs: %+v %+v", c, in)
	}
}

func TestKeptEditsAnimateFromTheirSourceOnKeyframeModels(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	var source, edit int64
	err := db.Write(ctx, func(tx *sql.Tx) error {
		insert := func(prompt string) (id int64, err error) {
			err = tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
				VALUES (?,'image','x',1,1,0,'image/png',?,'editor',0) RETURNING id`, a.ID, prompt).Scan(&id)
			return id, err
		}
		var err error
		if source, err = insert("a lantern in fog"); err != nil {
			return err
		}
		if edit, err = insert("a lantern in fog at dawn"); err != nil {
			return err
		}
		var card int64
		if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source,source_id,inputs)
			VALUES (?,'single','image','decided','x','x',0,'change',?,'{"mode":"edit"}') RETURNING id`, a.ID, source).Scan(&card); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,'like')", card, edit)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	bridge := func(cards map[string]capability.Set) (wire.Card, wire.Inputs) {
		t.Helper()
		var c wire.Card
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			b := builder{tx: tx, ctx: ctx, account: a, kind: "video", models: []string{"clip", "keys"}, cards: cards, rng: dreamtest.Seeded()}
			var err error
			c, err = b.bridge()
			return err
		}); err != nil {
			t.Fatal(err)
		}
		var in wire.Inputs
		_ = json.Unmarshal(c.Inputs, &in)
		return c, in
	}
	if c, _ := bridge(map[string]capability.Set{"clip": {StartFrame: true}}); c.Prompt != "" {
		t.Fatalf("without a keyframe model there is nothing to bridge: %+v", c)
	}
	c, in := bridge(map[string]capability.Set{"keys": {StartFrame: true, EndFrame: true}})
	if c.Source != "animate" || *c.SourceID != source || in.SourceID != source || c.Clip.Opening != source || c.Clip.Closing != edit || in.Model != "keys" || !slices.Equal(in.References, []int64{source, edit}) ||
		!slices.Equal(in.Roles, []string{"start", "end"}) {
		t.Fatalf("a liked edit should animate from its source to itself on a keyframe model: %+v %+v", c, in)
	}
	// Once either picture was animated, outside Dream too, or a waiting card animates it, it isn't again.
	for name, animate := range map[string]string{
		"source": `INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,created_at,parent_id) VALUES (900,?1,'video','v',1,1,5,'video/mp4','v','m',0,?2)`,
		"edit":   `INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,created_at,parent_id) VALUES (900,?1,'video','v',1,1,5,'video/mp4','v','m',0,?3)`,
		"card": `INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,source,source_id,inputs)
			VALUES (900,?1,'single','video','pending','x','x',0,'animate',?2,json_object('referenceIds',json_array(?2)))`,
	} {
		if err := db.Write(ctx, func(tx *sql.Tx) error { _, err := tx.ExecContext(ctx, animate, a.ID, source, edit); return err }); err != nil {
			t.Fatal(err)
		}
		if c, _ := bridge(map[string]capability.Set{"keys": {StartFrame: true, EndFrame: true}}); c.Prompt != "" {
			t.Errorf("%s: an animated picture was used again: %+v", name, c)
		}
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, "DELETE FROM media WHERE id=900")
			if err == nil {
				_, err = tx.ExecContext(ctx, "DELETE FROM dream_cards WHERE id=900")
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
}

// A clip offers its video model's compatible LoRAs to the motion writer instead of blindly bolting
// them onto an existing image: the favoured LoRA is offered at its strength, and edit LoRAs never.
func TestClipsTakeTheirModelsFavouredLoRAs(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict)
			VALUES (?,'image','x',1,1,0,'image/png','a lantern in fog','still',0,'star')`, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	k := loras.LoRAs{"motion": {Strength: .6, StrengthRange: []float64{.4, .8}}, "widen": {Role: loras.RoleEdit}}
	var offered [][]wire.LoRA
	for i := range 20 {
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			b := builder{tx: tx, ctx: ctx, account: a, kind: "video", models: []string{"clip"}, steering: taste.Steering{On: true},
				cards: map[string]capability.Set{"clip": {StartFrame: true}}, rng: rand.New(rand.NewPCG(uint64(i), 3)),
				catalogue: learn.Suited(map[string][]string{"clip": {"motion", "widen"}}, k)}
			b.learnt.LoRAs, b.learnt.Scores = k, map[string]float64{"lora:motion": 1, "lora:widen": .5}
			c, err := b.animate()
			var in wire.Inputs
			_ = json.Unmarshal(c.Inputs, &in)
			if len(learn.StackOf(in.Params["loras"])) != 0 {
				t.Errorf("animate should offer LoRAs to the motion writer rather than force-attaching them: %v", in.Params["loras"])
			}
			offered = append(offered, c.Clip.Offered)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	for _, stack := range offered {
		if len(stack) != 1 || stack[0] != (wire.LoRA{Name: "motion", Weight: .6}) {
			t.Fatalf("clips should offer the favoured LoRA at its strength and never the edit one: %v", offered)
		}
	}
}

// A clip on a model whose LoRAs Dream hasn't had judged offers an unjudged LoRA to the motion
// writer, and once every LoRA has been judged (with no comparison scores yet), keeps offering
// judged non-poor LoRAs weighted by mix weight.
func TestClipsTryUnjudgedAndJudgedVideoLoRAs(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict)
			VALUES (?,'image','x',1,1,0,'image/png','a lantern in fog','still',0,'star')`, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	// Untried LoRA is offered to the motion writer.
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		b := builder{tx: tx, ctx: ctx, account: a, kind: "video", models: []string{"clip"}, steering: taste.Steering{On: true},
			cards: map[string]capability.Set{"clip": {StartFrame: true}}, rng: dreamtest.Seeded(),
			catalogue: map[string][]string{"clip": {"motion"}}}
		b.learnt.Scores = map[string]float64{"lora:still_ink": 3}
		c, err := b.animate()
		if err != nil {
			return err
		}
		if len(c.Clip.Offered) != 1 || c.Clip.Offered[0] != (wire.LoRA{Name: "motion", Weight: 1}) {
			t.Fatalf("expected unjudged LoRA to be offered to motion writer: %+v", c.Clip.Offered)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	// Once all video LoRAs have been judged (untried exhausted) with no positive comparison score,
	// judged non-poor video LoRAs keep being offered while poor/avoided ones are excluded.
	m := learn.Mix{
		Judged: map[string]learn.Tally{
			"lora:good": {Liked: 8, Total: 10},
			"lora:poor": {Liked: 2, Total: 20},
		},
		Lean: learn.Leaning{Steering: taste.Steering{On: true,
			Never: taste.Side{Refs: []taste.Ref{{Kind: "loras", ID: "avoided", Never: true}}}}},
	}
	if got := m.Untried([]string{"good", "poor", "avoided"}, dreamtest.Seeded()); got != "" {
		t.Fatalf("expected untried to be exhausted, got %q", got)
	}
	params := map[string]any{}
	learn.Prefer(params, "clip", []string{"good", "poor", "avoided"}, learn.Learnt{}, 0, m, dreamtest.Seeded())
	if got := learn.Names(learn.StackOf(params["loras"])); !slices.Equal(got, []string{"good"}) {
		t.Fatalf("prefer should fall back to mix-weighted judged LoRA when untried is exhausted, got %v", got)
	}
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		b := builder{tx: tx, ctx: ctx, account: a, kind: "video", models: []string{"clip"}, steering: taste.Steering{On: true},
			cards: map[string]capability.Set{"clip": {StartFrame: true}}, rng: dreamtest.Seeded(), mix: m,
			catalogue: map[string][]string{"clip": {"good", "poor", "avoided"}}}
		c, err := b.animate()
		if err != nil {
			return err
		}
		if got := learn.Names(c.Clip.Offered); !slices.Equal(got, []string{"good"}) {
			t.Fatalf("animate should keep offering judged non-poor LoRAs and exclude poor/avoided ones: %v", got)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// A kept clip is compared with and without a LoRA, or at two strengths, from its own start picture
// at its own length; a clip on a model without LoRAs is made again on one that takes them.
func TestKeptClipsAreComparedOnTheirLoRAs(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	var picture, clip int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,'image','x',1,1,0,'image/png','a lantern','still',0) RETURNING id`, a.ID).Scan(&picture); err != nil {
			return err
		}
		var job int64
		if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
			VALUES (?,'video','clip','{}','done',0,0) RETURNING id`, a.ID).Scan(&job); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO job_references(job_id,position,media_id,role) VALUES (?,0,?,'start')", job, picture); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict,job_id,settings)
			VALUES (?,'video','y',1,1,8,'video/mp4','a lantern sways','clip',0,'star',?,'{"seconds":8,"loras":[{"name":"motion","strength":0.8}]}') RETURNING id`,
			a.ID, job).Scan(&clip)
	}); err != nil {
		t.Fatal(err)
	}
	compare := func(catalogue map[string][]string, cards map[string]capability.Set) (wire.Card, wire.Inputs) {
		t.Helper()
		var c wire.Card
		if err := db.Read(ctx, func(tx *sql.Tx) (err error) {
			b := builder{tx: tx, ctx: ctx, account: a, kind: "video", available: 5, models: []string{"clip", "other"},
				cards: cards, steering: taste.Steering{On: true}, catalogue: catalogue, rng: dreamtest.Seeded()}
			c, err = b.comparison()
			return err
		}); err != nil {
			t.Fatal(err)
		}
		var in wire.Inputs
		_ = json.Unmarshal(c.Inputs, &in)
		return c, in
	}
	for range 20 {
		c, in := compare(map[string][]string{"clip": {"motion", "grain"}}, nil)
		if c.Source != "comparison" || *c.SourceID != clip || c.Members != 2 || len(in.Sides) != 2 || (c.Axis != "lora" && c.Axis != "strength") ||
			!slices.Equal(in.References, []int64{picture}) || !slices.Equal(in.Roles, []string{"start"}) || in.Params["seconds"] != "8" {
			t.Fatalf("a kept clip should be compared on its LoRAs from its start: %+v %+v", c, in)
		}
		if n := learn.Differences(in.Sides[0], in.Sides[1], nil); n != 1 || in.Sides[0].Model != "clip" {
			t.Fatalf("sides should differ in one way on the clip's model, not %d: %+v", n, in.Sides)
		}
		for _, s := range in.Sides {
			for _, l := range learn.StackOf(s.Params["loras"]) {
				if l.Name != "motion" && l.Name != "grain" {
					t.Fatalf("a side lost its LoRA's name: %+v", in.Sides)
				}
			}
		}
	}
	others := map[string][]string{"other": {"grain"}}
	if c, _ := compare(others, nil); c.Prompt != "" {
		t.Fatalf("a model that can't start from the clip's picture can't remake it: %+v", c)
	}
	if _, in := compare(others, map[string]capability.Set{"other": {StartFrame: true}}); len(in.Sides) != 2 || in.Sides[0].Model != "other" || len(in.Params) != 0 {
		t.Fatalf("a clip on a model without LoRAs should be remade on one with them: %+v", in)
	}
}

func TestMakeJobsFiltersTextOnlyVideoModelsForStartFrameCards(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)})
	var cardID int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source,inputs)
			VALUES (?,'single','video','pending','a lantern sways','fixture',0,'animate','{"model":"t2v-only","referenceIds":[1]}') RETURNING id`, a.ID).Scan(&cardID)
	}); err != nil {
		t.Fatal(err)
	}
	c := wire.Card{ID: cardID, Kind: "video", Provider: provenance.ProviderRadiance, Members: 1, Source: "animate", Prompt: "a lantern sways",
		Inputs: json.RawMessage(`{"model":"t2v-only","referenceIds":[1]}`)}
	cards := map[string]capability.Set{
		"t2v-only": {Kind: "video", StartFrame: false},
		"i2v":      {Kind: "video", StartFrame: true},
	}
	if _, err := s.MakeJobs(ctx, a, c, []string{"t2v-only"}, nil, cards, 5, learn.Leaning{}); err != ErrLimits {
		t.Fatalf("start-frame video with only t2v model should return errLimits, got %v", err)
	}
	jobs, err := s.MakeJobs(ctx, a, c, []string{"t2v-only", "i2v"}, nil, cards, 5, learn.Leaning{})
	if err != nil || len(jobs) != 1 || jobs[0].Model != "i2v" {
		t.Fatalf("expected fallback to i2v model, got jobs=%+v err=%v", jobs, err)
	}
}

// A clip animates an older liked image when Taste rules out all the latest ones.
func TestAnimateReachesPastImagesTasteRulesOut(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for i := range 30 {
			prompt := "a clown in fog"
			if i == 0 {
				prompt = "a lantern in fog"
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict)
				VALUES (?,'image','x',1,1,0,'image/png',?,'m',0,'star')`, a.ID, prompt); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	var c wire.Card
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		var err error
		c, err = builder{s: New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)}), tx: tx, ctx: ctx, account: a, kind: "video", provider: provenance.ProviderRadiance, models: []string{"h3"},
			cards: map[string]capability.Set{"h3": {StartFrame: true}}, rng: dreamtest.Seeded(),
			steering: taste.Steering{On: true, Never: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "clown", Never: true}}}}}.idea()
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if c.Source != "animate" || c.Prompt != "a lantern in fog" {
		t.Fatalf("a new clip should animate the liked image Taste allows: %+v", c)
	}
}

// A love pair of clips starts on the liked clip's picture, model and size.
func TestLoveClipsStartWhereTheLikedClipDid(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	var picture, clip, cardID int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,'image','x',1,1,0,'image/png','a lantern','still',0) RETURNING id`, a.ID).Scan(&picture); err != nil {
			return err
		}
		var job int64
		if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
			VALUES (?,'video','i2v','{}','done',0,0) RETURNING id`, a.ID).Scan(&job); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO job_references(job_id,position,media_id,role) VALUES (?,0,?,'start')", job, picture); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict,job_id,settings,title)
			VALUES (?,'video','y',768,1152,5,'video/mp4','the lantern sways','i2v',0,'star',?,'{"size":"768x1152"}','Swaying Lantern') RETURNING id`, a.ID, job).Scan(&clip); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,members,kind,status,prompt,reason,created_at,source,source_id,inputs)
			VALUES (?,'pair',2,'video','pending','the lantern sways','fixture',0,'love',?,json_object('sourceMedia',?)) RETURNING id`, a.ID, clip, clip).Scan(&cardID)
	}); err != nil {
		t.Fatal(err)
	}
	c := wire.Card{ID: cardID, Kind: "video", Provider: provenance.ProviderRadiance, Format: "pair", Members: 2, Source: "love", SourceID: &clip,
		Prompt: "the lantern sways", Inputs: json.RawMessage(`{}`)}
	cards := map[string]capability.Set{"t2v-only": {Kind: "video"}, "i2v": {Kind: "video", StartFrame: true}}
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)})
	if err := s.WriteLoveClip(ctx, a, &c, []string{"t2v-only", "i2v"}, cards, 5, "sometimes", learn.Leaning{}); err != nil {
		t.Fatal(err)
	}
	jobs, err := s.MakeJobs(ctx, a, c, []string{"t2v-only", "i2v"}, nil, cards, 5, learn.Leaning{})
	if err != nil || len(jobs) != 2 {
		t.Fatalf("jobs=%+v err=%v", jobs, err)
	}
	for _, job := range jobs {
		var request map[string]any
		_ = json.Unmarshal(job.Request, &request)
		if job.Model != "i2v" || len(job.References) != 1 || job.References[0].ID != picture || job.References[0].Role != "start" || request["size"] != "768x1152" {
			t.Fatalf("a love clip should start on the liked clip's picture, model and size: %+v %v", job, request)
		}
		if job.ResultTitle != "Swaying Lantern" {
			t.Fatalf("a card's job should be named as its source is titled: %q", job.ResultTitle)
		}
	}
}

// A project's idea runs on its recipe, LoRAs and all, or as usual where a LoRA the recipe needs
// isn't there to load.
func TestProjectIdeasRunOnTheirRecipe(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	steps := int64(8)
	if _, err := db.Settings.SaveRecipe(ctx, a.ID, settings.Recipe{Name: "Ink", Kind: "image", Model: "theirs",
		Settings: provenance.Settings{Size: "832x1248", Steps: &steps, LoRAs: []provenance.LoRA{{Name: "grain", Strength: 0.6}}}}); err != nil {
		t.Fatal(err)
	}
	for _, listed := range [][]string{{"grain"}, nil} {
		var c wire.Card
		var draft writer.Writing
		if err := db.Read(ctx, func(tx *sql.Tx) (err error) {
			b := builder{s: New(&core.Service{Store: db}), tx: tx, ctx: ctx, account: a, kind: "image", provider: provenance.ProviderRadiance,
				models: []string{"theirs"}, draft: &draft, rng: dreamtest.Seeded(), listed: map[string][]string{"theirs": listed}}
			c, err = b.projectIdea(wire.Project{Name: "Reef", Brief: wire.Brief{Description: "a reef"}, Constraints: wire.Constraints{Recipes: []string{"ink"}}})
			return err
		}); err != nil {
			t.Fatal(err)
		}
		var in wire.Inputs
		_ = json.Unmarshal(c.Inputs, &in)
		if listed == nil {
			if in.Params != nil || draft.Sized {
				t.Fatalf("a recipe without its LoRA should be left alone: %+v", in)
			}
			continue
		}
		if stack := learn.StackOf(in.Params["loras"]); in.Model != "theirs" || in.Params["size"] != "832x1248" || in.Params["num_inference_steps"] != 8.0 ||
			!slices.Equal(stack, []wire.LoRA{{Name: "grain", Weight: 0.6}}) || !draft.Sized {
			t.Fatalf("the idea should run on the recipe: %+v", in)
		}
	}
}
