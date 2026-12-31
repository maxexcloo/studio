package generate

import (
	"cmp"
	"encoding/json"
	"reflect"

	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

// comparison is a new idea made two or three ways with one seed, varying one thing, so what it teaches comes
// with a picture the person has never seen. It starts from a like as any idea does.
func (b builder) comparison() (wire.Card, error) {
	c, err := b.written(false, false, b.settings.Exploration)
	if err != nil {
		return wire.Card{}, err
	}
	var in wire.Inputs
	if err := json.Unmarshal(c.Inputs, &in); err != nil {
		return wire.Card{}, err
	}
	axes := learn.ComparisonAxes(learn.Base{Model: in.Model, Params: in.Params}, b.models, b.catalogue, b.learnt, b.rng)
	if len(axes) == 0 {
		return wire.Card{}, nil
	}
	x, sides := learn.DrawAxis(axes, b.available)
	in.Sides, in.Params = apart(in.Params, sides)
	loaded := map[string]bool{}
	b.draft.LoRAs = nil
	for i, side := range in.Sides {
		in.Sides[i].Label = cmp.Or(side.Label, b.names[side.Model])
		for _, name := range learn.Names(learn.StackOf(side.Params["loras"])) {
			if !loaded[name] {
				loaded[name], b.draft.LoRAs = true, append(b.draft.LoRAs, name)
			}
		}
	}
	// The sides say which LoRAs load, so the writer chooses none.
	in.Offered, b.draft.Offered = nil, nil
	c.Source, c.Format, c.Members = "comparison", "pair", len(sides)
	c.Question, c.Axis, c.Subject, c.Reason = x.Question, x.Name, x.Subject, x.Why("a new idea", b.learnt.LoRAs)
	return wire.WithInputs(c, in), nil
}

// apart leaves each side only what sets it apart, and moves what every side keeps to the card's own settings,
// which its writer may still fit to the idea, as its frame.
func apart(params map[string]any, sides []wire.Side) ([]wire.Side, map[string]any) {
	for key := range learn.Carried(params) {
		delete(params, key)
	}
	for key, value := range sides[0].Params {
		for _, side := range sides[1:] {
			if other, ok := side.Params[key]; !ok || !reflect.DeepEqual(value, other) {
				value = nil
			}
		}
		if value == nil {
			continue
		}
		if params == nil {
			params = map[string]any{}
		}
		params[key] = value
		for _, side := range sides {
			delete(side.Params, key)
		}
	}
	return sides, params
}
