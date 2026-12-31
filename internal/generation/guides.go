package generation

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// guideKept is how long an MCP conversation is taken to still hold a guide it was sent.
const guideKept = 30 * time.Minute

// guidesSent is when each conversation's generate or models replies last carried each prompting guide.
var guidesSent = struct {
	sync.Mutex
	at map[string]time.Time
}{at: map[string]time.Time{}}

func (s Service) guideSentKey(ctx context.Context, a accounts.Account, guides []string) string {
	return fmt.Sprintf("%p/%d/%s/%s", s.Store, a.ID, jobrequest.From(ctx).Ref, strings.Join(guides, "\x00"))
}

// guidesOf are the prompting guides of a model among entries, or of a cloud model they leave out.
func (s Service) guidesOf(ctx context.Context, a accounts.Account, entries []ModelEntry, model string) ([]string, error) {
	kin := radiance.Kin(nil, model)
	if i := slices.IndexFunc(entries, func(e ModelEntry) bool { return e.ID == model }); i >= 0 {
		kin = entries[i].kin
	}
	return guides.Texts(ctx, s.Store, a, kin)
}

type guidedKey struct{}

// WithGuides names the prompting guides whoever writes the prompts queued under ctx was given, each
// as guides.Texts gives a model's, in place of any named before.
func WithGuides(ctx context.Context, guides ...[]string) context.Context {
	known := map[string]bool{}
	for _, texts := range guides {
		if len(texts) > 0 {
			known[strings.Join(texts, "\x00")] = true
		}
	}
	return context.WithValue(ctx, guidedKey{}, known)
}

// guided reports whether the writer of a call's prompts was given a model's guides: Chat's say so
// (WithGuides), and an MCP conversation's came with an earlier call's reply (newGuides, models).
func (s Service) guided(ctx context.Context, a accounts.Account, guides []string) bool {
	if known, ok := ctx.Value(guidedKey{}).(map[string]bool); ok {
		return known[strings.Join(guides, "\x00")]
	}
	guidesSent.Lock()
	defer guidesSent.Unlock()
	at, sent := guidesSent.at[s.guideSentKey(ctx, a, guides)]
	return sent && time.Since(at) <= guideKept
}

// asking has a call that names guides among its add-ons follow them, whatever its chat does.
func asking(ctx context.Context, addOns *[]string) context.Context {
	if addOns != nil && slices.Contains(*addOns, settings.AddOnGuides) {
		return guides.Following(ctx, true)
	}
	return ctx
}

// adapting is the Enhance level of each model a call's prompts are adapted for as they run: those with
// a prompting guide the prompts weren't written to. A prompt has one form, so where the writer knows
// the guides of several of the models, and they differ, it is adapted for each. A call that chooses its
// own enhance, or leaves guides out of its add-ons, keeps to that, as a chat with Follow Guides off does
// unless the call names guides itself.
func (s Service) adapting(ctx context.Context, a accounts.Account, args Request, entries []ModelEntry, models []string) (map[string]string, error) {
	out := map[string]string{}
	ctx = asking(ctx, args.EnhanceAddOns)
	if args.Enhance != "" || args.Kind == "audio" || !guides.Followed(ctx) || !a.Access.Features["promptAssistant"] ||
		args.EnhanceAddOns != nil && !slices.Contains(*args.EnhanceAddOns, settings.AddOnGuides) {
		return out, nil
	}
	guides, known := map[string]string{}, map[string]bool{}
	for _, model := range models {
		texts, err := s.guidesOf(ctx, a, entries, model)
		if err != nil {
			return nil, err
		}
		if len(texts) == 0 {
			continue
		}
		guides[model] = strings.Join(texts, "\x00")
		if s.guided(ctx, a, texts) {
			known[guides[model]] = true
		}
	}
	for model, guide := range guides {
		if len(known) != 1 || !known[guide] {
			out[model] = settings.EnhanceGuides
		}
	}
	return out, nil
}

// newGuides are the prompting guides of the models an MCP conversation hasn't had in the last
// half hour, by model, so a guide comes with its model's first use and again once a client has
// likely summarised it away.
func (s Service) newGuides(ctx context.Context, a accounts.Account, entries []ModelEntry, kind string, models []string) (map[string]string, error) {
	if entries == nil && slices.ContainsFunc(models, func(m string) bool { return s.Queue.ProviderOf(kind, m) != provenance.ProviderCloud }) {
		var err error
		if entries, err = s.catalogue(ctx, a, kind); err != nil {
			return nil, err
		}
	}
	out := map[string]string{}
	for _, model := range models {
		guides, err := s.guidesOf(ctx, a, entries, model)
		if err != nil {
			return nil, err
		}
		if len(guides) == 0 {
			continue
		}
		key := s.guideSentKey(ctx, a, guides)
		guidesSent.Lock()
		for k, at := range guidesSent.at {
			if time.Since(at) > guideKept {
				delete(guidesSent.at, k)
			}
		}
		_, sent := guidesSent.at[key]
		guidesSent.at[key] = cmp.Or(guidesSent.at[key], time.Now())
		guidesSent.Unlock()
		if !sent {
			out[model] = strings.Join(guides, "\n")
		}
	}
	return out, nil
}
