package models

import (
	"cmp"
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"

	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/store/database"
)

// Prompting is how a model takes its prompts, as the Library guide of its family says: the zero one is
// plain prose and no cuts.
type Prompting struct {
	// Format is the form its prompts are written in.
	Format h3.Format
	// Cuts is a video model that holds its people and place across a cut within a clip.
	Cuts bool
}

// GuidePrompting is what one guide says of it. What it leaves out stays as prompting.json has it.
type GuidePrompting struct {
	Format h3.Format `json:"format,omitempty"`
	Cuts   *bool     `json:"cuts,omitempty"`
}

// Promptings is the Prompting of each family anything is said of, by the ID its guide is filed under.
type Promptings map[string]Prompting

//go:embed prompting.json
var knownPrompting []byte

// known is prompting.json: how families take their prompts where no guide says, as in a Studio nobody
// has written one in.
var known = func() map[string]GuidePrompting {
	var out map[string]GuidePrompting
	if err := json.Unmarshal(knownPrompting, &out); err != nil {
		panic(err)
	}
	return out
}()

func (p Promptings) add(id string, says GuidePrompting) {
	if says == (GuidePrompting{}) {
		return
	}
	now := p[id]
	now.Format = cmp.Or(says.Format, now.Format)
	if says.Cuts != nil {
		now.Cuts = *says.Cuts
	}
	p[id] = now
}

// Of is the Prompting of the first of a model's kin (radiance.Kin) anything is said of.
func (p Promptings) Of(kin []string) Prompting {
	for _, key := range kin {
		if found, ok := p[key]; ok {
			return found
		}
	}
	return Prompting{}
}

// Promptings reads what every Library guide says of its models' prompts. An uncensored guide's counts
// for every account, as it says how the model works.
func (s *Store) Promptings(ctx context.Context) (Promptings, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, "SELECT id,data FROM library_items WHERE owner_id=0 AND kind='guides'")
	if err != nil {
		return nil, err
	}
	type guide struct {
		id   string
		says GuidePrompting
	}
	guides, err := database.Collect(rows, func(rows *sql.Rows) (g guide, err error) {
		var data []byte
		if err := rows.Scan(&g.id, &data); err != nil {
			return g, err
		}
		return g, json.Unmarshal(data, &g.says)
	})
	if err != nil {
		return nil, err
	}
	out := Promptings{}
	for id, says := range known {
		out.add(id, says)
	}
	for _, g := range guides {
		out.add(g.id, g.says)
	}
	return out, nil
}

// Prompting reads how a model of kin (radiance.Kin) takes its prompts.
func (s *Store) Prompting(ctx context.Context, kin []string) (Prompting, error) {
	all, err := s.Promptings(ctx)
	return all.Of(kin), err
}

// CloudSettings is what a cloud model's Library record says the model takes (modelnames.CloudTakes),
// nil where it says nothing.
func (s *Store) CloudSettings(ctx context.Context, model string) (json.RawMessage, error) {
	var says sql.NullString
	err := s.db.ReadDB.QueryRowContext(ctx, "SELECT data->'$.cloud' FROM library_items WHERE owner_id=0 AND kind='models' AND id=?", model).Scan(&says)
	if errors.Is(err, sql.ErrNoRows) || err == nil && !says.Valid {
		return nil, nil
	}
	return json.RawMessage(says.String), err
}
