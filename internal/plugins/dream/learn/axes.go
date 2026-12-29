package learn

import (
	"cmp"
	"encoding/json"
	"fmt"
	"log/slog"
	"maps"
	"math"
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

// axisWeights are how often each kind of comparison is drawn where the base offers it, in percent.
var axisWeights = map[string]float64{"model": 35, "lora": 30, "strength": 25, "wording": 5, "cfg": 2}

// poorCompared is how often a model the account likes poorly is compared, against another.
const poorCompared = .35

// tripleEvery: one comparison in this many compares three sides, where the base and allowance allow.
const tripleEvery = 4

var strengthLadder = []float64{.4, .6, .8, 1, 1.2}

// Axis is one setting a comparison can vary, with its sides and an optional third. Subject names
// what it asks about, so its verdicts can settle it.
type Axis struct {
	Name, Question, Subject string
	sides                   []wire.Side
	third                   *wire.Side
	wide                    bool
	weight                  float64
}

// Why is why a comparison varies the axis on what it starts from ("a clip you liked"), in one line.
func (x Axis) Why(on string, k library.LoRAs) string {
	_, id, _ := strings.Cut(x.Subject, ":")
	switch x.Name {
	case "model":
		return "Comparing models on " + on
	case "lora":
		if slices.ContainsFunc(x.sides, func(s wire.Side) bool { return strings.HasPrefix(s.Label, "Without ") }) {
			return "Seeing what " + k.Name(id) + " adds to " + on
		}
		return "Comparing LoRAs on " + on
	case "strength":
		return "Finding the best strength of " + k.Name(id) + " on " + on
	case "cfg":
		return "Comparing guidance on " + on
	}
	return "Comparing two wordings of " + on
}

// Learnt is what past comparisons and the Library tell the planner, with the family of each
// model that takes LoRAs.
type Learnt struct {
	Scores   map[string]float64
	Subjects map[string]subjectRecord
	// Spread is how far apart each axis's next comparison reaches (SubjectRecords).
	Spread map[string]int
	LoRAs  library.LoRAs
	// Own is how the account's own work loads each LoRA (OwnLoRAs).
	Own      map[string]loraUse
	Families map[string]string
	// Fits reports whether Radiance has confirmed a model applies a stack of LoRAs together; nil
	// confirms every stack.
	Fits func(model string, stack []string) bool
	// Distilled names the models run only at the guidance they were trained for (shape.distilled),
	// and guidance is each model's default guidance, as its card states.
	Distilled map[string]bool
	Guidance  map[string]float64
	// Poor reports whether the account likes a model's results too seldom to compare it as often as
	// others (poorCompared); nil for none.
	Poor func(model string) bool
	// Reword is true where a chat model can reword a prompt for a wording comparison.
	Reword bool
}

// ComparisonAxes lists what a comparison from this base can vary, within its project's limits:
// the model, a LoRA (with or without it, in place of one doing its job, or added to another), a
// LoRA's strength, guidance and the prompt's wording. Each side's LoRAs make sense together, and sides differ in
// one way only. A settled subject is left out, and the rest weigh by how often their comparisons showed a
// preference.
func ComparisonAxes(b Base, models []string, catalogue map[string][]string, p *wire.Project, k Learnt, rng *rand.Rand) []Axis {
	params, title := Carried(b.Params), k.LoRAs.Name
	same := func(label string, model string, change map[string]any) wire.Side {
		out := map[string]any{}
		maps.Copy(out, params)
		maps.Copy(out, change)
		return wire.Side{Label: label, Model: model, Params: out}
	}
	var c wire.Constraints
	if p != nil {
		c = p.Constraints
		models = slices.DeleteFunc(slices.Clone(models), func(m string) bool { return len(c.Models) > 0 && !slices.Contains(c.Models, m) })
	}
	if !slices.Contains(models, b.Model) {
		return nil
	}
	open := func(subject string) bool { return !k.Subjects[subject].settled() }
	confirmed := func(s wire.Side) bool {
		stack := Names(StackOf(s.Params["loras"]))
		return k.Fits == nil || len(stack) == 0 || k.Fits(s.Model, stack)
	}
	// The base's LoRAs are kept only as far as they make sense together on its model.
	stack := b.loras()
	stack = slices.DeleteFunc(stack, func(l wire.LoRA) bool { return !c.Allows(l.Name) })
	if fitting := k.LoRAs.Combine(Names(stack), b.Prompt, nil); len(fitting) < len(stack) {
		stack = slices.DeleteFunc(stack, func(l wire.LoRA) bool { return !slices.Contains(fitting, l.Name) })
		params["loras"] = stack
	}
	var out []Axis
	// Another model takes the same LoRAs, so it is compared only where it offers them all.
	others := slices.DeleteFunc(slices.Clone(models), func(m string) bool {
		if m == b.Model || !open(modelSubject(b.Model, m)) {
			return true
		}
		for _, l := range stack {
			if !slices.Contains(catalogue[m], l.Name) || k.LoRAs.Conflict(nil, l.Name, b.Prompt) != "" {
				slog.Info("Dream skipped a model comparison", "model", m, "lora", l.Name, "reason", "the model can't take the base's LoRAs")
				return true
			}
		}
		return false
	})
	// The models compared with the base are drawn by how often comparing them showed a preference
	// and, as unanimous model comparisons widen the spread, by how far they are from the base: of
	// another family, or distilled against full.
	priority := func(m string) float64 {
		far := 0
		if k.Families[m] != "" && k.Families[b.Model] != "" && k.Families[m] != k.Families[b.Model] {
			far++
		}
		if k.Distilled[m] != k.Distilled[b.Model] {
			far++
		}
		weight := k.Subjects[modelSubject(b.Model, m)].priority() * float64(1+k.Spread["model"]*far)
		if k.Poor != nil && k.Poor(m) {
			weight *= poorCompared
		}
		return weight
	}
	if len(others) > 0 {
		// Each model runs at its own default guidance so CFG-3 and CFG-1 models never bleed into one another.
		modelSide := func(model string) wire.Side {
			out := map[string]any{}
			maps.Copy(out, params)
			delete(out, "guidance_scale")
			return wire.Side{Model: model, Params: out}
		}
		other := drawn(rng, others, priority)
		x := Axis{Name: "model", Question: "Which model?", Subject: modelSubject(b.Model, other),
			sides: []wire.Side{modelSide(b.Model), modelSide(other)}}
		if rest := slices.DeleteFunc(others, func(m string) bool { return m == other }); len(rest) > 0 {
			third := drawn(rng, rest, priority)
			side := modelSide(third)
			x.third = &side
		}
		out = append(out, x)
	}
	in := func(name string) bool {
		return slices.ContainsFunc(stack, func(l wire.LoRA) bool { return l.Name == name })
	}
	trials := slices.Clone(stack)
	for _, name := range catalogue[b.Model] {
		if c.Allows(name) && !in(name) {
			trials = append(trials, k.Recorded(name))
		}
	}
	// LoRAs whose comparisons showed a preference without settling it go first, those the account
	// loads on the base's model ahead; untried ones count as showing one, so comparisons cover the
	// catalogue.
	rank := func(l wire.LoRA) float64 {
		return k.Subjects["lora:"+l.Name].priority() * k.paired(l.Name, b.Model) / (1 + math.Abs(k.Scores["lora:"+l.Name]))
	}
	slices.SortStableFunc(trials, func(x, y wire.LoRA) int { return cmpFloat(rank(y), rank(x)) })
	// A LoRA tried on the base must suit its model and prompt; one doing the job of a LoRA in the
	// stack takes that LoRA's place.
	trials = slices.DeleteFunc(trials, func(l wire.LoRA) bool {
		return !in(l.Name) && k.LoRAs.Conflict(nil, l.Name, b.Prompt) != ""
	})
	// mix is the stack without some LoRAs and with others added or restrengthened, each in place of
	// one doing its job.
	mix := func(remove []string, add ...wire.LoRA) []wire.LoRA {
		out := slices.DeleteFunc(slices.Clone(stack), func(l wire.LoRA) bool { return slices.Contains(remove, l.Name) })
		for _, l := range add {
			rival := k.LoRAs.Rival(Names(out), l.Name)
			out = slices.DeleteFunc(out, func(e wire.LoRA) bool { return e.Name == l.Name || e.Name == rival })
			out = append(out, l)
		}
		return out
	}
	toggled := slices.DeleteFunc(slices.Clone(trials), func(l wire.LoRA) bool { return !open("lora:" + l.Name) })
	if len(toggled) > 0 {
		first := toggled[0]
		x := Axis{Name: "lora", Question: "Which LoRA?", Subject: "lora:" + first.Name, sides: []wire.Side{
			same("With "+title(first.Name), b.Model, map[string]any{"loras": mix(nil, first)}),
			same("Without "+title(first.Name), b.Model, map[string]any{"loras": mix([]string{first.Name})}),
		}}
		// One in place of a LoRA doing its job is compared with that LoRA.
		if rival := k.LoRAs.Rival(Names(stack), first.Name); rival != "" {
			x.sides[1] = same("With "+title(rival), b.Model, nil)
		}
		// An on/off LoRA is only ever compared with and without it. Two LoRAs doing one job never
		// stack, so they are compared one against the other.
		if len(toggled) > 1 && !k.LoRAs.Of(first.Name).OnOff && !k.LoRAs.Of(toggled[1].Name).OnOff && rng.IntN(3) != 2 {
			second := toggled[1]
			if k.LoRAs.Rival([]string{first.Name}, second.Name) != "" {
				x.sides = []wire.Side{x.sides[0], same("With "+title(second.Name), b.Model, map[string]any{"loras": mix(nil, second)})}
			} else {
				third := same("With "+title(second.Name), b.Model, map[string]any{"loras": mix([]string{first.Name}, second)})
				both := same(title(first.Name)+" + "+title(second.Name), b.Model, map[string]any{"loras": mix(nil, first, second)})
				// A mix Radiance hasn't confirmed stays a comparison with and without the first.
				if confirmed(both) {
					x = Axis{Name: "lora", Question: "Which LoRA mix?", Subject: x.Subject, wide: true, third: &third, sides: []wire.Side{
						same("With "+title(first.Name), b.Model, map[string]any{"loras": mix([]string{second.Name}, first)}), both,
					}}
				}
			}
		}
		out = append(out, x)
	}
	if i := slices.IndexFunc(trials, func(l wire.LoRA) bool {
		return !k.LoRAs.Of(l.Name).OnOff && open("strength:"+l.Name) && len(ladder(k.LoRAs, l.Name)) > 2
	}); i >= 0 {
		target := trials[i]
		var changed []float64
		for _, strength := range ladder(k.LoRAs, target.Name) {
			if strength != target.Weight {
				changed = append(changed, strength)
			}
		}
		slices.SortStableFunc(changed, func(x, y float64) int { return cmpFloat(math.Abs(y-target.Weight), math.Abs(x-target.Weight)) })
		label := func(w float64) string { return title(target.Name) + " " + strconv.FormatFloat(w, 'f', -1, 64) }
		at := func(w float64) wire.Side {
			return same(label(w), b.Model, map[string]any{"loras": mix(nil, wire.LoRA{Name: target.Name, Weight: w})})
		}
		third := at(changed[1])
		// A strength already compared weighs less, keeping at least a quarter.
		share := 1 / math.Max(1, math.Min(4, math.Abs(k.Scores["lora:"+target.Name])+1))
		out = append(out, Axis{Name: "strength", Question: "Which LoRA strength?", Subject: "strength:" + target.Name, wide: true,
			weight: axisWeights["strength"] * share, sides: []wire.Side{at(target.Weight), at(changed[0])}, third: &third})
	}
	// Guidance steps a third either side of the base's, else the card's default, so the ladder keeps
	// to the model's own scale; an unguided or distilled model has none.
	cfg, ok := core.Number(params["guidance_scale"])
	if !ok {
		cfg = k.Guidance[b.Model]
	}
	if cfg > 1 && !k.Distilled[b.Model] {
		round := func(v float64) float64 { return math.Round(v*2) / 2 }
		// A third either way, or further as unanimous guidance comparisons widen the spread.
		step := float64(k.Spread["cfg"]+1) / 3
		next, other := round(cfg*(1+step)), round(cfg/(1+2*step))
		x := Axis{Name: "cfg", Question: "Which guidance?", Subject: "cfg:" + b.Model}
		for _, g := range []float64{cfg, next, other} {
			g = clampRange(g, c.Ranges["cfg"])
			if g > 1 && !slices.ContainsFunc(x.sides, func(s wire.Side) bool { return s.Params["guidance_scale"] == g }) {
				x.sides = append(x.sides, same(fmt.Sprintf("Guidance %g", g), b.Model, map[string]any{"guidance_scale": g}))
			}
		}
		out = append(out, splitThird(x))
	}
	if k.Reword {
		out = append(out, Axis{Name: "wording", Question: "Which wording?",
			sides: []wire.Side{same("Original Wording", b.Model, nil), same(NewWording, b.Model, nil)}})
	}
	// A comparison is planned only where Radiance has confirmed the LoRAs every side loads, as
	// MakeJobs makes none whose side would lose one.
	out = slices.DeleteFunc(out, func(x Axis) bool {
		return slices.ContainsFunc(x.sides, func(s wire.Side) bool { return !confirmed(s) })
	})
	for i, x := range out {
		if x.third != nil && !confirmed(*x.third) {
			out[i].third = nil
		}
	}
	for i, x := range out {
		if len(x.sides) == 2 {
			out[i] = oneDifference(x, k.LoRAs)
		}
	}
	out = slices.DeleteFunc(out, func(x Axis) bool { return len(x.sides) < 2 || !open(x.Subject) })
	for i := range out {
		x := &out[i]
		x.weight = cmp.Or(x.weight, axisWeights[x.Name]) * k.Subjects[x.Subject].priority()
		// Unanimous LoRA comparisons favour trying a LoRA or its rival over a strength tweak.
		if x.Name == "lora" {
			x.weight *= float64(1 + k.Spread["lora"])
		}
	}
	return out
}

// oneDifference keeps a comparison's sides one change apart: a third side further from either
// side is left out, as is a second side further from the first, and each is logged.
func oneDifference(x Axis, k library.LoRAs) Axis {
	if Differences(x.sides[0], x.sides[1], k) > 1 {
		slog.Info("Dream reshaped a comparison", "subject", x.Subject, "left out", cmp.Or(x.sides[1].Label, x.sides[1].Model),
			"reason", "it differs from "+cmp.Or(x.sides[0].Label, x.sides[0].Model)+" in more than one way")
		x.sides = x.sides[:1]
		if x.third != nil && Differences(x.sides[0], *x.third, k) <= 1 {
			x.sides, x.third = append(x.sides, *x.third), nil
		}
	}
	if x.third != nil && (Differences(*x.third, x.sides[0], k) > 1 || len(x.sides) > 1 && Differences(*x.third, x.sides[1], k) > 1) {
		slog.Info("Dream reshaped a comparison", "subject", x.Subject, "left out", cmp.Or(x.third.Label, x.third.Model),
			"reason", "it differs from another side in more than one way")
		x.third = nil
	}
	return x
}

// Differences counts the changes between two sides: the model, each other setting, each LoRA
// added, removed or restrengthened, and a LoRA in place of one doing its job counts once.
func Differences(a, b wire.Side, k library.LoRAs) int {
	n := 0
	if a.Model != b.Model {
		n++
	}
	keys := map[string]bool{}
	for key := range a.Params {
		keys[key] = true
	}
	for key := range b.Params {
		keys[key] = true
	}
	delete(keys, "loras")
	for key := range keys {
		x, _ := json.Marshal(a.Params[key])
		y, _ := json.Marshal(b.Params[key])
		if string(x) != string(y) {
			n++
		}
	}
	from, to := StackOf(a.Params["loras"]), StackOf(b.Params["loras"])
	var added []string
	for _, l := range to {
		i := slices.IndexFunc(from, func(f wire.LoRA) bool { return f.Name == l.Name })
		switch {
		case i < 0:
			added = append(added, l.Name)
		case from[i].Weight != l.Weight:
			n++
		}
	}
	for _, l := range from {
		if slices.ContainsFunc(to, func(t wire.LoRA) bool { return t.Name == l.Name }) {
			continue
		}
		n++
		if rival := k.Rival(added, l.Name); rival != "" {
			added = slices.DeleteFunc(added, func(name string) bool { return name == rival })
		}
	}
	return n + len(added)
}

// modelSubject names a comparison of two models, whichever was the base.
func modelSubject(a, b string) string {
	pair := []string{a, b}
	slices.Sort(pair)
	return "model:" + strings.Join(pair, "|")
}

// splitThird moves a third side into an axis' optional third.
func splitThird(x Axis) Axis {
	if len(x.sides) == 3 {
		third := x.sides[2]
		x.sides, x.third = x.sides[:2], &third
	}
	return x
}

func clampRange(value float64, r wire.Span) float64 {
	if r.Min != nil {
		value = max(value, *r.Min)
	}
	if r.Max != nil {
		value = min(value, *r.Max)
	}
	return value
}

func cmpFloat(a, b float64) int {
	switch {
	case a < b:
		return -1
	case a > b:
		return 1
	}
	return 0
}

// DrawAxis picks a comparison by weight and decides its sides, in random order.
func DrawAxis(axes []Axis, available int) (Axis, []wire.Side) {
	var total float64
	for _, x := range axes {
		total += x.weight
	}
	roll := rand.Float64() * total
	picked := axes[len(axes)-1]
	for _, x := range axes {
		if roll -= x.weight; roll < 0 {
			picked = x
			break
		}
	}
	sides := slices.Clone(picked.sides)
	if picked.third != nil && available >= 3 && (picked.wide || rand.IntN(tripleEvery) == tripleEvery-1) {
		sides = append(sides, *picked.third)
	}
	rand.Shuffle(len(sides), func(i, j int) { sides[i], sides[j] = sides[j], sides[i] })
	return picked, sides
}

// attributes are what a comparison side had of the things comparisons vary.
func attributes(model string, params map[string]any) []string {
	out := []string{"model:" + model}
	raw, _ := json.Marshal(params["loras"])
	var stack []wire.LoRA
	_ = json.Unmarshal(raw, &stack)
	for _, l := range stack {
		out = append(out, "lora:"+l.Name, fmt.Sprintf("strength:%s@%.1f", l.Name, l.Weight))
	}
	if cfg, ok := core.Number(params["guidance_scale"]); ok {
		out = append(out, fmt.Sprintf("cfg:%s:%g", model, math.Round(cfg*2)/2))
	}
	return out
}

// Recorded is a LoRA at the strength Dream starts it from: the account's usual one for it in its
// own work, else its Library record's, else full strength, held to the record's range.
func (k Learnt) Recorded(name string) wire.LoRA {
	return wire.LoRA{Name: name, Weight: within(k.LoRAs, name, cmp.Or(k.Own[name].strength, k.LoRAs.Of(name).Strength, 1))}
}

// Favoured is a LoRA at the strength the account's comparisons favour, else as recorded.
func (k Learnt) Favoured(name string) wire.LoRA {
	l := k.Recorded(name)
	if strength, _ := k.best("strength:" + name + "@"); strength != "" {
		l.Weight, _ = strconv.ParseFloat(strength, 64)
		l.Weight = within(k.LoRAs, name, l.Weight)
	}
	return l
}

// best is what the account's comparisons prefer most of what starts with prefix, and by how much.
func (k Learnt) best(prefix string) (name string, top float64) {
	for attr, score := range k.Scores {
		if rest, ok := strings.CutPrefix(attr, prefix); ok && score > top {
			name, top = rest, score
		}
	}
	return name, top
}

// Suits weighs a LoRA on a model by what the account's comparisons taught of it and where its own work
// loads it (paired).
func (k Learnt) Suits(name, model string) float64 {
	return min(max(scoreFloor, 1+k.Scores["lora:"+name]), scoreCeiling) * k.paired(name, model)
}

// paired weighs a LoRA on a model by the share of the account's own loads of it made on that
// model, up to double; a LoRA their own work never loads weighs the same on every model.
func (k Learnt) paired(name, model string) float64 {
	use := k.Own[name]
	if use.loads == 0 {
		return 1
	}
	return 1 + float64(use.models[model])/float64(use.loads)
}

// A wording comparison makes its base again as written and as the writer rewords it (reworded).
const (
	NewWording = "New Wording"
	Reworded   = "Describe the same picture in new words: keep every subject, action, setting, light and framing, and change only the wording and structure, as the model's prompting guide prefers."
)

// How much two images share for one to carry on the other: at least followOverlap of their prompts'
// words, or embeddings at most followDistance apart.
const (
	followOverlap  = .2
	followDistance = .3
)

// spreadHistory is how many of an axis's latest comparisons set its spread, and maxSpread the
// widest it gets: guidance three thirds either way, a far model or a LoRA axis three times as
// likely.
const (
	spreadHistory = 6
	maxSpread     = 2
)
