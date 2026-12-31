package modelnames

import (
	_ "embed"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"unicode"
)

// cloudModels is cloud_models.json, what Studio knows of cloud image and video models, as their
// gateways list little but an ID. A family's models are named from its least to its most specific,
// and each adds to or replaces what those before it say. A Library model record's cloud settings go
// over all of it (CloudCard.Over).
var cloudModels = func() (out struct {
	// Kinds is what any cloud model of a kind takes.
	Kinds map[string]json.RawMessage
	// VideoShapes are the shapes a size is sent as to a video model that lists none.
	VideoShapes []string
	Families    []cloudFamily
}) {
	if err := json.Unmarshal(cloudModelsJSON, &out); err != nil {
		panic(err)
	}
	return out
}()

//go:embed cloud_models.json
var cloudModelsJSON []byte

type cloudFamily struct {
	// Name is how its models' IDs start.
	Name string
	Kind string
	// Hosted is a family only a cloud gateway ever serves, under these names, so its models are known
	// for cloud ones before the gateway is asked. Any other's name may be a local model's too.
	Hosted bool
	// Within is a family named anywhere in its models' IDs.
	Within bool
	// Aliases are other names old records call the family by.
	Aliases []string
	Models  []struct {
		Name string
		// Only leaves out the models whose names go on from Name.
		Only bool
		CloudCard
		raw json.RawMessage
	}
	raw json.RawMessage
}

func (f *cloudFamily) UnmarshalJSON(raw []byte) error {
	type plain cloudFamily
	var models struct{ Models []json.RawMessage }
	if err := errors.Join(json.Unmarshal(raw, (*plain)(f)), json.Unmarshal(raw, &models)); err != nil {
		return err
	}
	f.raw = slices.Clone(raw)
	for i := range f.Models {
		f.Models[i].raw = models.Models[i]
	}
	return nil
}

// CloudCard is what a cloud image or video model takes, as Radiance's cards say of its own models.
type CloudCard struct {
	Kind string `json:"kind,omitempty"`
	// Quota names the usage meter the model draws on.
	Quota string `json:"quota,omitempty"`
	// MediaHosts are where its results are downloaded from, beside the gateway.
	MediaHosts []string `json:"mediaHosts,omitempty"`
	CloudTakes
}

// CloudTakes is the part of a CloudCard a Library model record may change, under its cloud key.
type CloudTakes struct {
	// Edit is an image model that changes a picture, and References how many pictures one takes.
	Edit       bool `json:"edit,omitempty"`
	References int  `json:"references,omitempty"`
	// StartFrame and EndFrame are a video model that starts and ends on a picture, and Audio one that
	// makes sound.
	StartFrame bool         `json:"startFrame,omitempty"`
	EndFrame   bool         `json:"endFrame,omitempty"`
	Audio      bool         `json:"audio,omitempty"`
	Length     *CloudLength `json:"length,omitempty"`
	// Aspects are the only shapes it takes, Qualities its quality choices and Resolutions its
	// resolutions, smallest first; it picks for itself when given none. An empty list takes no choice,
	// and a missing one says nothing.
	Aspects     []string `json:"aspects,omitempty"`
	Qualities   []string `json:"qualities,omitempty"`
	Resolutions []string `json:"resolutions,omitempty"`
	// EndResolutions are its resolutions for a clip that ends on a picture, where they differ.
	EndResolutions []string `json:"endResolutions,omitempty"`
}

// CloudLength is how long a cloud model's clips are, in frames.
type CloudLength struct {
	MinFrames int     `json:"minFrames"`
	MaxFrames int     `json:"maxFrames"`
	FrameStep int     `json:"frameStep"`
	FPS       float64 `json:"fps"`
}

// Over is the card with a Library record's own settings over it.
func (c CloudCard) Over(record json.RawMessage) (CloudCard, error) {
	if len(record) == 0 {
		return c, nil
	}
	return c, json.Unmarshal(record, &c.CloudTakes)
}

// goes reports whether id is name, or goes on from it with one of separators.
func goes(id, name, separators string) bool {
	rest, ok := strings.CutPrefix(id, name)
	return ok && (rest == "" || strings.ContainsRune(separators, rune(rest[0])))
}

// segments are the parts of a gateway's ID, lower-cased. It may name a maker before the model, which
// isn't its family, and a variant after it, as in fal-ai/veo3/fast.
func segments(id string) []string {
	parts := strings.Split(strings.ToLower(strings.TrimPrefix(id, "cloud/")), "/")
	if len(parts) > 1 {
		parts = parts[1:]
	}
	return parts
}

// CloudCardOf is what a cloud model that makes kind takes.
func CloudCardOf(kind, id string) CloudCard {
	var card CloudCard
	// Each layer is part of cloud_models.json, which already parsed.
	_ = json.Unmarshal(cloudModels.Kinds[kind], &card)
	for _, f := range cloudModels.Families {
		names := []string{id}
		if !f.Hosted {
			names = segments(id)
		}
		is := func(name, separators string) bool {
			return slices.ContainsFunc(names, func(part string) bool { return goes(part, name, separators) })
		}
		if (f.Kind != "" && f.Kind != kind) || !is(f.Name, "-_.") && !(f.Within && strings.Contains(strings.ToLower(id), f.Name)) {
			continue
		}
		_ = json.Unmarshal(f.raw, &card)
		for _, m := range f.Models {
			if separators := map[bool]string{false: "-"}[m.Only]; is(m.Name, separators) {
				_ = json.Unmarshal(m.raw, &card)
			}
		}
		break
	}
	card.Kind = kind
	return card
}

// CloudKind is the kind of media a cloud model's ID says it makes, "" where it says none, for a
// gateway that lists no more of it (as standard OpenAI and LiteLLM model lists do).
func CloudKind(id string) string {
	if kind := HostedKind(id); kind != "" {
		return kind
	}
	parts := segments(id)
	base := parts[len(parts)-1]
	for _, kind := range []string{"video", "image"} {
		for _, f := range cloudModels.Families {
			if f.Kind == kind && (goes(base, f.Name, "-_.") || strings.HasSuffix(f.Name, "-") && strings.HasPrefix(base, f.Name)) {
				return kind
			}
		}
	}
	for _, kind := range []string{"image", "video"} {
		if strings.Contains(base, "-"+kind+"-") || strings.HasSuffix(base, "-"+kind) {
			return kind
		}
	}
	return ""
}

// HostedFamily is the family of a model only the cloud serves, known by its name alone, or "".
func HostedFamily(id string) string {
	for _, f := range cloudModels.Families {
		if f.Hosted && goes(id, f.Name, "-") {
			return f.Name
		}
	}
	return ""
}

// HostedKind is the kind of media a model only the cloud serves makes, or "".
func HostedKind(id string) string {
	for _, f := range cloudModels.Families {
		if !f.Hosted || !goes(id, f.Name, "-") {
			continue
		}
		for _, m := range f.Models {
			if m.Kind != "" && goes(id, m.Name, "-") {
				return m.Kind
			}
		}
	}
	return ""
}

// HostedFamilies lists the families only the cloud serves.
func HostedFamilies() []string {
	var out []string
	for _, f := range cloudModels.Families {
		if f.Hosted {
			out = append(out, f.Name)
		}
	}
	return out
}

// HostedNamed is the hosted family or model an old record's name stands for, "" for any other: its
// family by an alias, or a model with its kind put first, as video-<family>-1.5.
func HostedNamed(name string) string {
	for _, f := range cloudModels.Families {
		if !f.Hosted {
			continue
		}
		if slices.Contains(f.Aliases, name) {
			return f.Name
		}
		for _, kind := range []string{"image", "video"} {
			if rest, ok := strings.CutPrefix(name, kind+"-"+f.Name+"-"); ok {
				return f.Name + "-" + kind + "-" + rest
			}
		}
	}
	return ""
}

// QuotaHosts are where the results of every model drawing on a usage meter are downloaded from.
func QuotaHosts(quota string) []string {
	var out []string
	for _, f := range cloudModels.Families {
		var card CloudCard
		if json.Unmarshal(f.raw, &card) == nil && card.Quota == quota {
			out = append(out, card.MediaHosts...)
		}
	}
	return out
}

// CloudVideoShapes are the shapes a size is sent as to a video model that lists none.
func CloudVideoShapes() []string { return cloudModels.VideoShapes }

// CloudFamilyOf is the family a cloud generation model's ID names, which its prompting guide may be
// filed under: its well-known name (cloud_models.json) or its ID without its version.
func CloudFamilyOf(id string) string {
	parts := segments(id)
	for _, next := range []func(rune) bool{
		func(r rune) bool { return strings.ContainsRune("-_.", r) },
		// A version may follow the name directly, as in veo3.
		unicode.IsDigit,
	} {
		for _, segment := range slices.Backward(parts) {
			for _, f := range cloudModels.Families {
				stem := strings.TrimSuffix(f.Name, "-")
				rest, ok := strings.CutPrefix(segment, stem)
				if ok && (rest == "" || next(rune(rest[0]))) {
					return stem
				}
			}
		}
	}
	base := parts[len(parts)-1]
	// Strip trailing version segments (digits/dots) for generic model IDs.
	words := strings.Split(base, "-")
	for len(words) > 1 {
		last := words[len(words)-1]
		if last != "" && (unicode.IsDigit(rune(last[0])) || last == "pro" || last == "lite" || last == "fast" || last == "mini" || last == "turbo" || last == "preview") {
			words = words[:len(words)-1]
			continue
		}
		break
	}
	return strings.Join(words, "-")
}
