package generate

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"math/rand/v2"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/statistics"
	"github.com/maxexcloo/studio/internal/upkeep"
	"github.com/maxexcloo/studio/internal/wording"
)

// ErrGone says a saved item has nothing left to make a card from.
var ErrGone = errors.New("Nothing says what the saved item shows")

// ErrLooking says a saved card waits for a vision model to look at its item, while others go ahead.
var ErrLooking = errors.New("A vision model is yet to look at the saved item")

// lookWithin is how long a saved card waits for Studio's vision model, which works only when nobody
// needs the GPUs, usually overnight: a day holds one such night. After it the card goes by its title.
const lookWithin = 24 * time.Hour

// seenCharacters bounds what a vision model says of a saved item, over the 250 words it is asked for.
const seenCharacters = 2000

// SavedReason is why a saved card was made.
func SavedReason(in wire.SavedInput) string {
	what := "an image"
	if in.Kind == "video" {
		what = "a video"
	}
	lead := "Inspired by "
	if in.Recreate {
		lead = "Recreating "
	}
	return lead + what + " you saved from " + projects.SiteName[in.Site]
}

// SavedModels are what a saved card may be made with: the models to choose from with their
// capabilities and families, and the LoRAs each may load, none on the cloud.
type SavedModels struct {
	Models    []string
	Cards     map[string]capability.Set
	Families  map[string]string
	Catalogue map[string][]string
	// Seconds and LongClips are the account's clip settings.
	Seconds   int
	LongClips string
}

// WriteSaved writes a waiting saved card's prompt from what its site, its import and, at most once, a
// vision model say of the item, for a model that has the LoRAs it was made with where one does. No
// model that generates is ever shown the item: a clip is made from text alone. It is ErrLooking until
// the vision model has looked, and ErrGone when nothing says what the item shows.
func (s *Service) WriteSaved(ctx context.Context, a accounts.Account, c *wire.Card, m SavedModels, lean learn.Leaning) error {
	var in wire.Inputs
	if err := json.Unmarshal(c.Inputs, &in); err != nil {
		return err
	}
	if in.Saved == nil {
		return ErrGone
	}
	if c.Prompt != "" && slices.Contains(m.Models, in.Model) {
		return nil
	}
	if s.Assistant == nil || s.Radiance == nil {
		return choosing.ErrNoModel
	}
	item, imported, err := s.savedItem(ctx, a, c, *in.Saved)
	if err != nil {
		return err
	}
	if item.Prompt == "" && item.Caption == "" && in.Saved.Seen == "" && !in.Saved.Looked && s.Vision() != "" && s.Background != nil && (imported != nil || item.Picture.Fetch != nil) {
		s.lookAtSaved(a, c.ID, in.Saved.Site, item, imported)
		return ErrLooking
	}
	shows := cmp.Or(item.Prompt, in.Saved.Seen, item.Caption)
	if shows == "" && item.Title == "" {
		return ErrGone
	}
	// A title alone says too little to recreate anything.
	if shows == "" {
		in.Saved.Recreate = false
	}
	c.Reason = SavedReason(*in.Saved)

	steering := lean.Steering
	rng := rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))
	var offered []wire.LoRA
	var known loras.LoRAs
	var notes []taste.Note
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		in.Model, offered, known, err = s.savedModel(ctx, tx, a, c.Kind, item.LoRAs, in.Saved.Recreate, m, lean, rng)
		if err == nil && steering.On {
			notes, _ = s.Taste().Notes(ctx, tx, a.ID, writer.ShownNotes)
		}
		return err
	}); err != nil {
		return err
	}
	in.Offered, in.Params = learn.Names(offered), savedShape(c, *in.Saved, item.Shape, m.Cards[in.Model])
	ctx, writers := asking.WithWriters(ctx)
	w := writer.Writing{Kind: c.Kind, Model: in.Model, Source: savedSource(item, in.Saved.Seen), Offered: offered, Known: known, Excluded: steering.Phrases()}
	site := "Saved from " + projects.SiteName[in.Saved.Site]
	if shows == "" {
		site += ", known only by its title"
	}
	idea := ""
	if in.Saved.Recreate {
		in.Ideas = []provenance.PromptStep{{Step: provenance.StepIdea, Detail: site, Prompt: core.TrimPrompt(shows)}}
	} else {
		step, err := s.writer.SavedIdea(ctx, a, w)
		if err != nil {
			return err
		}
		if step.Detail != "" {
			site += " · " + step.Detail
		}
		step.Detail = site
		in.Ideas, idea = []provenance.PromptStep{step}, step.Prompt
	}
	written := wire.WithInputs(*c, in)
	if c.Kind == "image" {
		err = s.writer.WriteSaved(ctx, a, &written, w, idea)
	} else {
		written.Prompt = in.Ideas[0].Prompt
		written.Clip = wire.ClipWriting{Excluded: steering.Phrases(), Taste: writer.ClipTasteLines(steering, rng, notes), Avoided: writer.SoftDislikes(steering), Offered: offered, Known: known}
		err = s.writer.WriteClip(ctx, a, &written, m.Cards, m.Seconds, m.LongClips)
	}
	if err != nil {
		return err
	}
	written.WroteBy(writers)
	*c = written
	return s.writer.SavePending(ctx, a.ID, c)
}

// savedItem is what a saved item's site says of it, and what the gallery does once imported.
func (s *Service) savedItem(ctx context.Context, a accounts.Account, c *wire.Card, in wire.SavedInput) (plugin.Saved, *items.Media, error) {
	var item plugin.Saved
	err := error(sql.ErrNoRows)
	if read := s.Saves[in.Site]; read != nil {
		item, err = read(ctx, a, in.Key)
	}
	if ctx.Err() != nil {
		return item, nil, ctx.Err()
	}
	if c.SourceID != nil {
		kept, failed := s.Store.Items.Media(ctx, a.ID, *c.SourceID)
		if failed == nil {
			item.Prompt = cmp.Or(strings.TrimSpace(item.Prompt), kept.Prompt)
			item.Caption = cmp.Or(strings.TrimSpace(kept.Caption), item.Caption)
			item.Title = cmp.Or(item.Title, kept.Title)
			if kept.Width > 0 && kept.Height > 0 {
				item.Shape = float64(kept.Width) / float64(kept.Height)
			}
			item.Prompt = media.WithoutLoras(item.Prompt)
			return item, &kept, nil
		}
		if !errors.Is(failed, sql.ErrNoRows) {
			return item, nil, failed
		}
	}
	if err != nil {
		slog.Warn("Dream could not read a saved item", "account", a.ID, "site", in.Site, "error", err)
		return item, nil, ErrGone
	}
	item.Prompt = media.WithoutLoras(item.Prompt)
	return item, nil, nil
}

// savedSource is all that is known of a saved item, for a writer.
func savedSource(item plugin.Saved, seen string) string {
	line := func(lead, text string) string {
		if text = strings.TrimSpace(text); text == "" {
			return ""
		}
		return lead + wording.Truncate(text, seenCharacters)
	}
	return prompts.Lines(line("Its prompt: ", item.Prompt), line("What it shows: ", cmp.Or(seen, item.Caption)), line("Its title: ", item.Title))
}

// Looking reports whether a saved card waits for a vision model to look at its item.
func (s *Service) Looking(card int64) bool {
	_, waits := s.looking.Load(card)
	return waits
}

// lookAtSaved has Studio's vision model describe a saved item's still once Background gives it a turn,
// off Dream's loop, and keeps what it said on the card, which Dream then writes. Only a busy Radiance
// is asked again; any other failure, or no turn within lookWithin, leaves the card what else is known.
func (s *Service) lookAtSaved(a accounts.Account, card int64, site string, item plugin.Saved, imported *items.Media) {
	if _, waits := s.looking.LoadOrStore(card, true); waits {
		return
	}
	s.GoTask(func() {
		seen, err := s.look(a, card, item, imported)
		// Studio stopping is no answer.
		if s.Context.Err() == nil {
			if err != nil {
				slog.Warn("Dream could not look at a saved item", "account", a.ID, "card", card, "site", site, "error", err)
			}
			if !radiance.Busy(err) || errors.Is(err, context.DeadlineExceeded) {
				if err := s.Store.Write(s.Context, func(tx *sql.Tx) error {
					_, err := tx.ExecContext(s.Context, `UPDATE dream_cards SET inputs=json_set(inputs,'$.saved.looked',json('true'),'$.saved.seen',?)
						WHERE id=? AND account_id=? AND status='pending'`, seen, card, a.ID)
					return err
				}); err != nil {
					slog.Warn("Dream could not keep what a saved item shows", "account", a.ID, "card", card, "error", err)
				}
			}
		}
		s.looking.Delete(card)
		s.Signal(a.ID)
	})
}

// look is what the vision model says of a saved item's still, or "" when its card was withdrawn meanwhile.
func (s *Service) look(a accounts.Account, card int64, item plugin.Saved, imported *items.Media) (string, error) {
	created, waiting, err := s.savedWaits(s.Context, card)
	if err != nil || !waiting {
		return "", err
	}
	vision := s.Vision()
	ctx, cancel := context.WithDeadline(asking.Because(asking.WithJob(choosing.WithAccount(s.Context, a), "saved"), vision, statistics.ReasonVision), created.Add(lookWithin))
	defer cancel()
	var image string
	if imported != nil {
		if image, err = s.Media.ThumbnailURL(*imported, 1<<20); err != nil {
			return "", err
		}
	} else {
		images, missing := plugin.Look(ctx, s.Media, []plugin.Picture{item.Picture})
		if len(images) == 0 {
			return "", errors.New("its picture is " + missing[0])
		}
		image = "data:" + images[0].MIME + ";base64," + base64.StdEncoding.EncodeToString(images[0].Data)
	}
	var seen string
	if err := s.Background.Do(ctx, upkeep.Vision, vision, func(ctx context.Context) error {
		if _, waiting, err := s.savedWaits(ctx, card); err != nil || !waiting {
			return err
		}
		ctx, cancel := context.WithTimeout(ctx, writer.WriterWait)
		defer cancel()
		reply, err := asking.See(ctx, s.Radiance, vision, prompts.DescribeImage, []string{image})
		seen = strings.TrimSpace(radiance.WithoutThinking(reply))
		return err
	}); err != nil {
		return "", err
	}
	if asking.Declined(seen, nil) {
		return "", radiance.ErrRefused
	}
	return wording.Truncate(seen, seenCharacters), nil
}

// savedWaits is when a card was made and whether it still waits.
func (s *Service) savedWaits(ctx context.Context, card int64) (created time.Time, waiting bool, err error) {
	var at int64
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT created_at,status='pending' FROM dream_cards WHERE id=?", card).Scan(&at, &waiting)
	})
	return time.UnixMilli(at), waiting, err
}

// savedModel draws a saved card's model as any other's, from those that have a LoRA the item was made
// with while any does, and offers its writer those LoRAs and any others in turn (offer): none where Taste
// leans away from LoRAs. Only recreating the item brings one of its own that rests.
func (s *Service) savedModel(ctx context.Context, tx *sql.Tx, a accounts.Account, kind string, used []string, recreate bool, m SavedModels, lean learn.Leaning, rng *rand.Rand) (model string, offered []wire.LoRA, known loras.LoRAs, err error) {
	if known, err = loras.Read(ctx, tx); err != nil {
		return "", nil, nil, err
	}
	k := learn.Learnt{LoRAs: known, Families: m.Families}
	if k.Scores, err = learn.AxisScores(ctx, tx, a.ID, s.Compare(), 0); err != nil {
		return "", nil, nil, err
	}
	if k.Own, err = learn.OwnLoRAs(ctx, tx, a.ID); err != nil {
		return "", nil, nil, err
	}
	mix, err := learn.ReadMix(ctx, tx, a.ID, kind)
	if err != nil {
		return "", nil, nil, err
	}
	if mix.Added, err = modelrecords.Added(ctx, tx); err != nil {
		return "", nil, nil, err
	}
	if err = s.learn.KeepRun(ctx, tx, a.ID, kind, &mix); err != nil {
		return "", nil, nil, err
	}
	mix.Lean = lean
	if err = s.quality.SteerByQuality(ctx, tx, a.ID, &mix); err != nil {
		return "", nil, nil, err
	}
	catalogue := map[string][]string{}
	if lean.Steering.TraitLean("loras") >= 1 {
		catalogue = learn.Suited(m.Catalogue, known)
	}
	matching := func(model string) []string {
		return slices.DeleteFunc(slices.Clone(used), func(id string) bool { return !slices.Contains(catalogue[model], id) || !recreate && mix.Rests(id) })
	}
	models := m.Models
	if with := slices.DeleteFunc(slices.Clone(models), func(model string) bool { return len(matching(model)) == 0 }); len(with) > 0 {
		models = with
	}
	model = mix.Model(models, k.Scores, rng)
	for _, id := range matching(model) {
		if len(offered) < offeredLoRAs {
			offered = append(offered, k.Recorded(id))
		}
	}
	rest := slices.DeleteFunc(slices.Clone(catalogue[model]), func(id string) bool { return slices.Contains(learn.Names(offered), id) })
	b := builder{learnt: k, mix: mix, rng: rng, steering: lean.Steering}
	for _, l := range b.offer(rest) {
		if len(offered) < offeredLoRAs {
			offered = append(offered, l)
		}
	}
	return model, offered, known, nil
}

// savedShape gives a recreation its item's own shape, at the model's usual pixels; an inspired card
// takes the model's.
func savedShape(c *wire.Card, in wire.SavedInput, shape float64, card capability.Set) map[string]any {
	params := map[string]any{}
	if !in.Recreate || shape < .25 || shape > 4 || c.Provider != provenance.ProviderRadiance {
		return params
	}
	if c.Kind == "video" {
		params["target"] = map[string]string{"aspect_ratio": requests.AspectRatio(shape)}
		return params
	}
	if width, height := radiance.Size(card.DefaultSize); width > 0 && height > 0 {
		if size := card.Fit(shape, width*height); size != "" {
			params["size"] = size
		}
	}
	return params
}
