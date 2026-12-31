// Package deck reads Dream's screens: its cards and their filters, status, estimate, activity and morning.
package deck

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"math"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
)

// sourceGroups gathers card sources as the deck's Filters offer them.
var sourceGroups = map[string][]string{
	"ideas":       {"explore", "taste"},
	"likes":       {"steer", "love", "revisit", "series", "change", "animate", "remaster", "extend"},
	"comparisons": {"comparison"},
	"projects":    {"project"},
	"characters":  {"character"},
	"saves":       {"saved"},
}

func groupOf(source string) string {
	for group, sources := range sourceGroups {
		if slices.Contains(sources, source) {
			return group
		}
	}
	return ""
}

// deckFilter narrows the deck: by kind, aspect, family, format, video length, LoRA, source,
// model and project, oldest first or mixed (optionally seeded) if asked.
type deckFilter struct {
	kind, aspect, family, format, length, lora, source, model, seed string
	familyModels, familyPrefixes                                    []string
	project                                                         int64
	oldest, mixed                                                   bool
}

// CardSorts are the deck's orders, the first its usual one.
var CardSorts = []string{"mixed", "newest", "oldest"}

var cardFormats = []string{"single", "pair", "set"}

var cardAspects = map[string]string{
	"landscape": "m.width*100 > m.height*103",
	"portrait":  "m.height*100 > m.width*103",
	"square":    "m.width > 0 AND m.height > 0 AND m.width*100 <= m.height*103 AND m.height*100 <= m.width*103",
}

var cardLengths = map[string]string{
	"short":    "m.duration > 0 AND m.duration <= 6.5",
	"medium":   "m.duration > 6.5 AND m.duration <= 11",
	"long":     "m.duration > 11 AND m.duration <= 19",
	"extended": "m.duration > 19",
}

func aspectOf(width, height int) string {
	if width <= 0 || height <= 0 {
		return ""
	}
	if width*100 > height*103 {
		return "landscape"
	}
	if height*100 > width*103 {
		return "portrait"
	}
	return "square"
}

func lengthOf(kind string, duration float64) string {
	if kind != "video" || duration <= 0 {
		return ""
	}
	if duration <= 6.5 {
		return "short"
	}
	if duration <= 11 {
		return "medium"
	}
	if duration <= 19 {
		return "long"
	}
	return "extended"
}

// mixedPool is how many of the newest ready cards a mixed deck is drawn from.
const mixedPool = 1000

// apart is how many cards the deck keeps unlike one another in a row, as far as those left allow.
const apart = 3

// unlike is the place in from of the first card least like the last apart cards of out by its traits, one shared
// with a nearer card counting for more than with all the further ones.
func unlike[T any](from, out []T, traits func(T) []string) int {
	near := map[string]int{}
	for back := 1; back <= min(apart, len(out)); back++ {
		for _, trait := range traits(out[len(out)-back]) {
			near[trait] += 1 << (apart - back)
		}
	}
	best, least := 0, math.MaxInt
	for i, card := range from {
		alike := 0
		for _, trait := range traits(card) {
			alike += near[trait]
		}
		if alike < least {
			best, least = i, alike
		}
		if least == 0 {
			break
		}
	}
	return best
}

// pickMixed is n of the ready cards (newest first), old and new: the newest half and the rest
// spread evenly through the older ones, taken in turn from each, each unlike those before it by
// traits as far as those left allow.
func pickMixed[T any](cards []T, n int, traits func(T) []string) []T {
	if len(cards) <= n {
		return interleave(cards, nil, traits)
	}
	newer, older := cards[:n/2], cards[n/2:]
	picked := make([]T, 0, n-n/2)
	for i := range n - n/2 {
		picked = append(picked, older[i*len(older)/(n-n/2)])
	}
	return interleave(newer, picked, traits)
}

// interleave takes from a and b in turn, each time the card least like those just taken.
func interleave[T any](a, b []T, traits func(T) []string) []T {
	a, b = slices.Clone(a), slices.Clone(b)
	out := make([]T, 0, len(a)+len(b))
	for turn := 0; len(a)+len(b) > 0; turn++ {
		from := &a
		if turn%2 == 1 && len(b) > 0 || len(a) == 0 {
			from = &b
		}
		i := unlike(*from, out, traits)
		out = append(out, (*from)[i])
		*from = slices.Delete(*from, i, i+1)
	}
	return out
}

// mixSeed derives an affine permutation modulo the prime 4294967311, matching listing.Gallery's Shuffle.
func mixSeed(seed string) (uint64, uint64) {
	sum := sha256.Sum256([]byte(seed))
	return 1 + uint64(binary.BigEndian.Uint32(sum[:4]))%4294967310, uint64(binary.BigEndian.Uint32(sum[4:8]))
}

// pickSeeded orders pool deterministically by seed, then takes up to n cards, each the one least like
// those just taken.
func pickSeeded(pool []mixedCandidate, n int, seed string, traits func(mixedCandidate) []string) []mixedCandidate {
	a, b := mixSeed(seed)
	hash := func(id int64) uint64 { return (uint64(id)*a + b) % 4294967311 }
	ordered := slices.Clone(pool)
	slices.SortFunc(ordered, func(x, y mixedCandidate) int {
		if d := cmp.Compare(hash(x.id), hash(y.id)); d != 0 {
			return d
		}
		return cmp.Compare(x.id, y.id)
	})
	out := make([]mixedCandidate, 0, min(n, len(ordered)))
	for len(ordered) > 0 && len(out) < n {
		i := unlike(ordered, out, traits)
		out = append(out, ordered[i])
		ordered = slices.Delete(ordered, i, i+1)
	}
	return out
}

type CardQuery struct {
	Kind    string `json:"-" query:"kind"`
	Aspect  string `json:"-" query:"aspect"`
	Family  string `json:"-" query:"family"`
	Format  string `json:"-" query:"format"`
	Length  string `json:"-" query:"length"`
	LoRA    string `json:"-" query:"lora"`
	Source  string `json:"-" query:"source"`
	Model   string `json:"-" query:"model"`
	Seed    string `json:"-" query:"seed"`
	Project string `json:"-" query:"project"`
	Sort    string `json:"-" query:"sort"`
	Cursor  string `json:"-" query:"cursor"`
}

// Cards is the Dream feed: the ready cards, comparisons and sets among them; the unfinished ones are
// counted apart.
func (s *Service) Cards(ctx context.Context, a accounts.Account, in CardQuery) (wire.CardPage, error) {
	return s.cardsView(ctx, a, "active", 0, in)
}

type ResultsQuery struct {
	wire.Named
	CardQuery
}

func (s *Service) ProjectResults(ctx context.Context, a accounts.Account, in ResultsQuery) (wire.CardPage, error) {
	if in.ID <= 0 {
		return wire.CardPage{}, plugin.ToolError{Message: "Invalid Dream project"}
	}
	return s.cardsView(ctx, a, "project", in.ID, in.CardQuery)
}

func (s *Service) cardsView(ctx context.Context, a accounts.Account, view string, projectID int64, q CardQuery) (wire.CardPage, error) {
	const limit = 20
	if q.Sort != "" && !slices.Contains(CardSorts, q.Sort) {
		return wire.CardPage{}, plugin.Choose(CardSorts)
	}
	f := deckFilter{
		kind:    q.Kind,
		aspect:  q.Aspect,
		family:  q.Family,
		format:  q.Format,
		length:  q.Length,
		lora:    q.LoRA,
		source:  q.Source,
		model:   q.Model,
		seed:    q.Seed,
		project: projectID,
		oldest:  view == "active" && q.Sort == "oldest",
		mixed:   view == "active" && (q.Sort == "" || q.Sort == "mixed"),
	}
	if f.kind != "" && f.kind != "image" && f.kind != "video" {
		return wire.CardPage{}, plugin.ToolError{Message: "Choose image or video"}
	}
	if _, ok := cardAspects[f.aspect]; f.aspect != "" && !ok {
		return wire.CardPage{}, plugin.ToolError{Message: "Choose landscape, portrait or square"}
	}
	if f.format != "" && !slices.Contains(cardFormats, f.format) {
		return wire.CardPage{}, plugin.ToolError{Message: "Choose single, pair or set"}
	}
	if _, ok := cardLengths[f.length]; f.length != "" && !ok {
		return wire.CardPage{}, plugin.ToolError{Message: "Choose short, medium, long or extended"}
	}
	if _, ok := sourceGroups[f.source]; f.source != "" && !ok {
		return wire.CardPage{}, plugin.ToolError{Message: "Choose ideas, likes, comparisons, projects, characters or saves"}
	}
	if q.Project != "" && view == "active" {
		number, err := strconv.ParseInt(q.Project, 10, 64)
		if err != nil || number <= 0 {
			return wire.CardPage{}, plugin.ToolError{Message: "Invalid Dream project"}
		}
		f.project = number
	}
	cursor := int64(math.MaxInt64)
	if view == "active" {
		cursor = 0
	}
	if q.Cursor != "" {
		number, err := strconv.ParseInt(q.Cursor, 10, 64)
		if err != nil || number <= 0 {
			return wire.CardPage{}, plugin.ToolError{Message: "Invalid Dream card cursor"}
		}
		cursor = number
	}
	var modelFamilies modelrecords.Families
	if view == "active" || f.family != "" {
		modelFamilies = modelrecords.LoadFamilies(ctx, s.Radiance, s.Store)
		if f.family != "" {
			f.familyModels, f.familyPrefixes = modelFamilies.Resolve([]string{f.family})
		}
	}
	nameOf := modelnames.Namer(ctx, s.Store.Models)
	out := wire.CardPage{Cards: []wire.Card{}}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		if projectID != 0 {
			if _, err := projects.GetProject(ctx, tx, a.ID, projectID); err != nil {
				return err
			}
		}
		var leading []wire.Card
		if view == "active" {
			if leading, err = readLeadingCards(ctx, tx, a.ID, f, cursor, limit); err != nil {
				return err
			}
		}
		if len(leading) >= limit {
			out.Cards = leading[:limit]
		} else if f.mixed {
			if out.Cards, err = readMixedCards(ctx, tx, a.ID, view, f, cursor, limit); err != nil {
				return err
			}
		} else if out.Cards, err = readCards(ctx, tx, a.ID, view, f, cursor, limit+1); err != nil {
			return err
		}
		if len(leading) > 0 && len(leading) < limit {
			seen := make(map[int64]bool, len(leading))
			for _, c := range leading {
				seen[c.ID] = true
			}
			merged := slices.Clone(leading)
			for _, c := range out.Cards {
				if !seen[c.ID] {
					merged = append(merged, c)
					if len(merged) >= limit {
						break
					}
				}
			}
			out.Cards = merged
		}
		if view == "active" {
			if out.Total, err = countCards(ctx, tx, a.ID, view, f, cursor); err != nil {
				return err
			}
			if out.Facets, err = readFacets(ctx, tx, a.ID, f.kind, f.family, modelFamilies, nameOf); err != nil {
				return err
			}
		}
		return EmbedMedia(ctx, tx, a.ID, out.Cards)
	})
	if err != nil {
		return wire.CardPage{}, err
	}
	if len(out.Cards) > limit {
		out.Cards = out.Cards[:limit]
		// The deck deals its newest cards first and doesn't page.
		if view != "active" {
			out.NextCursor = strconv.FormatInt(out.Cards[limit-1].ID, 10)
		}
	}
	nameCards(out.Cards, modelFamilies, nameOf)
	return out, nil
}

// nameCards names the models of the cards' jobs, results and parents.
func nameCards(cards []wire.Card, families modelrecords.Families, nameOf func(string) string) {
	for i := range cards {
		for j := range cards[i].Jobs {
			job := &cards[i].Jobs[j]
			job.Family = families.Family(job.Model)
			if job.Model != "" {
				job.ModelName = nameOf(job.Model)
			}
			for k := range job.Media {
				if m := &job.Media[k]; m.Model != "" && (m.ModelName == "" || m.ModelName == m.Model) {
					m.ModelName = nameOf(m.Model)
				}
			}
		}
		if p := cards[i].Parent; p != nil && p.Model != "" && (p.ModelName == "" || p.ModelName == p.Model) {
			p.ModelName = nameOf(p.Model)
		}
	}
}

// readFacets reads what the deck's cards of a kind differ by.
func readFacets(ctx context.Context, tx *sql.Tx, account int64, kind, family string, families modelrecords.Families, nameOf func(string) string) (*wire.DeckFacets, error) {
	rows, err := tx.QueryContext(ctx, `SELECT DISTINCT c.source,c.format,coalesce(c.project_id,0),coalesce(j.model,''),
		coalesce(m.width,0),coalesce(m.height,0),coalesce(m.duration,0),coalesce(m.kind,'')
		FROM dream_cards c
		LEFT JOIN dream_jobs d ON d.card_id=c.id AND d.active=1
		LEFT JOIN jobs j ON j.id=d.job_id
		LEFT JOIN media m ON m.job_id=d.job_id AND m.deleted_at IS NULL
		WHERE c.account_id=?1 AND c.status='ready' AND (?2='' OR c.kind=?2)`, account, kind)
	if err != nil {
		return nil, err
	}
	out := wire.DeckFacets{
		Aspects:  []string{},
		Formats:  []string{},
		Lengths:  []string{},
		Models:   []string{},
		Projects: []int64{},
		Sources:  []string{},
	}
	if _, err := database.Collect(rows, func(rows *sql.Rows) (none struct{}, err error) {
		var source, format, model, mediaKind string
		var project int64
		var width, height int
		var duration float64
		if err := rows.Scan(&source, &format, &project, &model, &width, &height, &duration, &mediaKind); err != nil {
			return none, err
		}
		if g := groupOf(source); g != "" && !slices.Contains(out.Sources, g) {
			out.Sources = append(out.Sources, g)
		}
		if format != "" && source != "character" && !slices.Contains(out.Formats, format) {
			out.Formats = append(out.Formats, format)
		}
		if model != "" && !slices.Contains(out.Models, model) {
			out.Models = append(out.Models, model)
		}
		if fam := families.Family(model); fam != "" && !slices.Contains(out.Families, fam) {
			out.Families = append(out.Families, fam)
		}
		if project != 0 && !slices.Contains(out.Projects, project) {
			out.Projects = append(out.Projects, project)
		}
		if a := aspectOf(width, height); a != "" && !slices.Contains(out.Aspects, a) {
			out.Aspects = append(out.Aspects, a)
		}
		if l := lengthOf(mediaKind, duration); l != "" && !slices.Contains(out.Lengths, l) {
			out.Lengths = append(out.Lengths, l)
		}
		return none, nil
	}); err != nil {
		return nil, err
	}
	rows, err = tx.QueryContext(ctx, `SELECT DISTINCT l.name FROM dream_cards c
		JOIN dream_jobs d ON d.card_id=c.id AND d.active=1
		JOIN media m ON m.job_id=d.job_id AND m.deleted_at IS NULL
		JOIN media_loras l ON l.media_id=m.id
		WHERE c.account_id=?1 AND c.status='ready' AND (?2='' OR c.kind=?2)
		ORDER BY l.name`, account, kind)
	if err != nil {
		return nil, err
	}
	names, err := database.Collect(rows, func(rows *sql.Rows) (name string, err error) { return name, rows.Scan(&name) })
	if err != nil {
		return nil, err
	}
	out.LoRAs = slices.DeleteFunc(names, func(name string) bool { return name == "" })
	slices.Sort(out.Aspects)
	slices.Sort(out.Families)
	slices.Sort(out.Formats)
	slices.Sort(out.Models)
	slices.Sort(out.Projects)
	slices.Sort(out.Sources)
	if len(out.Models) > 0 {
		out.ModelNames = make(map[string]string, len(out.Models))
		for _, m := range out.Models {
			out.ModelNames[m] = nameOf(m)
		}
	}
	if len(out.Families) > 0 {
		out.FamilyNames = make(map[string]string, len(out.Families))
		// Families that read the same are one choice, by the key already chosen where one is.
		out.Families = families.Distinct(out.Families, []string{family})
		for _, fam := range out.Families {
			out.FamilyNames[fam] = families.Label(fam)
		}
	}
	return &out, nil
}

const CardColumns = `SELECT c.id,c.format,c.members,c.source,c.question,c.axis,c.subject,c.kind,c.status,c.prompt,c.reason,c.error,c.verdict,c.created_at,c.source_id,c.parent_card,
	c.provider,c.project_id,c.pass_reason,c.inputs,
	(SELECT json_group_array(json_object('id',j.id,'model',j.model,'label',d.label,'status',j.status,'progress',j.progress,'mediaIds',json((SELECT json_group_array(m.id ORDER BY m.id) FROM media m WHERE m.job_id=j.id))) ORDER BY j.id)
	FROM dream_jobs d JOIN jobs j ON j.id=d.job_id WHERE d.card_id=c.id AND d.active=1),
	(SELECT json_group_array(json_object('mediaId',m.media_id,'choice',m.choice,'aiScore',m.ai_score,'aiNote',m.ai_note) ORDER BY m.media_id)
	FROM dream_members m WHERE m.card_id=c.id)
	FROM dream_cards c `

func cardsWhereSQL(account int64, view string, f deckFilter, cursor int64) (string, []any) {
	where := []string{"c.account_id=?"}
	args := []any{account}
	switch view {
	case "active":
		where = append(where, "c.status='ready'")
		if cursor > 0 {
			where = append(where, "c.id>?")
			args = append(args, cursor)
		}
		if f.project != 0 {
			where = append(where, "c.project_id=?")
			args = append(args, f.project)
		}
	case "project":
		where = append(where, "c.project_id=?", "c.project_id IS NOT NULL", "c.status!='withdrawn'", "c.id<?")
		args = append(args, f.project, cursor)
	}
	if f.kind != "" {
		where = append(where, "c.kind=?")
		args = append(args, f.kind)
	}
	if f.format != "" {
		where = append(where, "c.format=? AND c.source!='character'")
		args = append(args, f.format)
	}
	if f.source != "" {
		raw, _ := json.Marshal(sourceGroups[f.source])
		where = append(where, "c.source IN (SELECT value FROM json_each(?))")
		args = append(args, string(raw))
	}
	if f.model != "" {
		where = append(where, "EXISTS (SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id WHERE d.card_id=c.id AND d.active=1 AND j.model=?)")
		args = append(args, f.model)
	}
	if f.family != "" {
		var parts []string
		if len(f.familyModels) > 0 {
			raw, _ := json.Marshal(f.familyModels)
			parts = append(parts, "j.model IN (SELECT value FROM json_each(?))")
			args = append(args, string(raw))
		}
		for _, prefix := range f.familyPrefixes {
			parts = append(parts, "j.model = ? OR j.model LIKE ?")
			args = append(args, prefix, prefix+"-%")
		}
		if len(parts) == 0 {
			where = append(where, "0")
		} else {
			where = append(where, "EXISTS (SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id WHERE d.card_id=c.id AND d.active=1 AND ("+strings.Join(parts, " OR ")+"))")
		}
	}
	if f.lora != "" {
		where = append(where, "EXISTS (SELECT 1 FROM dream_jobs d JOIN media m ON m.job_id=d.job_id JOIN media_loras l ON l.media_id=m.id WHERE d.card_id=c.id AND d.active=1 AND m.deleted_at IS NULL AND l.name=?)")
		args = append(args, f.lora)
	}
	if expr, ok := cardAspects[f.aspect]; ok {
		where = append(where, "EXISTS (SELECT 1 FROM dream_jobs d JOIN media m ON m.job_id=d.job_id WHERE d.card_id=c.id AND d.active=1 AND m.deleted_at IS NULL AND "+expr+")")
	}
	if expr, ok := cardLengths[f.length]; ok {
		where = append(where, "EXISTS (SELECT 1 FROM dream_jobs d JOIN media m ON m.job_id=d.job_id WHERE d.card_id=c.id AND d.active=1 AND m.deleted_at IS NULL AND m.kind='video' AND "+expr+")")
	}
	return "WHERE " + strings.Join(where, " AND "), args
}

func cardsFilterSQL(account int64, view string, f deckFilter, cursor int64) (string, []any) {
	where, args := cardsWhereSQL(account, view, f, cursor)
	order := "DESC"
	if f.oldest {
		order = "ASC"
	}
	return where + " ORDER BY c.id " + order, args
}

func countCards(ctx context.Context, tx *sql.Tx, account int64, view string, f deckFilter, cursor int64) (int, error) {
	where, args := cardsWhereSQL(account, view, f, cursor)
	var total int
	return total, tx.QueryRowContext(ctx, `SELECT count(*) FROM dream_cards c `+where, args...).Scan(&total)
}

func CollectCards(rows *sql.Rows) ([]wire.Card, error) {
	return database.Collect(rows, func(rows *sql.Rows) (wire.Card, error) {
		var c wire.Card
		var jobs, choices, inputs []byte
		if err := rows.Scan(&c.ID, &c.Format, &c.Members, &c.Source, &c.Question, &c.Axis, &c.Subject, &c.Kind, &c.Status, &c.Prompt, &c.Reason, &c.Error, &c.Verdict, &c.CreatedAt, &c.SourceID, &c.ParentCard,
			&c.Provider, &c.ProjectID, &c.PassReason, &inputs, &jobs, &choices); err != nil {
			return c, err
		}
		c.Inputs, c.SourceGroup = inputs, groupOf(c.Source)
		var jobRows []struct {
			wire.CardJob
			MediaIDs []int64 `json:"mediaIds"`
		}
		if err := json.Unmarshal(jobs, &jobRows); err != nil {
			return c, err
		}
		c.Jobs = make([]wire.CardJob, len(jobRows))
		for i, r := range jobRows {
			c.Jobs[i], c.Jobs[i].IDs = r.CardJob, r.MediaIDs
		}
		if err := json.Unmarshal(choices, &c.Choices); err != nil {
			return c, err
		}
		return c, nil
	})
}

// readLeadingCards are the ready cards the deck deals first: those just undone, then a character.
func readLeadingCards(ctx context.Context, tx *sql.Tx, account int64, f deckFilter, cursor int64, limit int) ([]wire.Card, error) {
	where, args := cardsWhereSQL(account, "active", f, cursor)
	args = append(args, limit)
	rows, err := tx.QueryContext(ctx, CardColumns+where+` AND (c.undone_at IS NOT NULL OR c.source='character') ORDER BY c.undone_at DESC, c.id DESC LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	return CollectCards(rows)
}

func readCards(ctx context.Context, tx *sql.Tx, account int64, view string, f deckFilter, cursor int64, limit int) ([]wire.Card, error) {
	clause, args := cardsFilterSQL(account, view, f, cursor)
	args = append(args, limit)
	rows, err := tx.QueryContext(ctx, CardColumns+clause+` LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	return CollectCards(rows)
}

type mixedCandidate struct {
	id     int64
	kind   string
	source string
	model  string
	// from is the like or item it was made from, project and loras its others.
	from    string
	project int64
	loras   []string
}

// traits are what a card has that the deck keeps apart: its kind, group and model together, and what it was
// made from, its project and each LoRA.
func (c mixedCandidate) traits() []string {
	out := []string{c.kind + "|" + groupOf(c.source) + "|" + c.model}
	if c.from != "" {
		out = append(out, "from:"+c.from)
	}
	if c.project != 0 {
		out = append(out, "project:"+strconv.FormatInt(c.project, 10))
	}
	for _, name := range c.loras {
		out = append(out, "lora:"+name)
	}
	return out
}

func readMixedCards(ctx context.Context, tx *sql.Tx, account int64, view string, f deckFilter, cursor int64, limit int) ([]wire.Card, error) {
	clause, args := cardsFilterSQL(account, view, f, cursor)
	args = append(args, mixedPool)
	rows, err := tx.QueryContext(ctx, `SELECT c.id,c.kind,c.source,
		coalesce((SELECT j.model FROM dream_jobs d JOIN jobs j ON j.id=d.job_id WHERE d.card_id=c.id AND d.active=1 ORDER BY j.id LIMIT 1),''),
		coalesce('#'||c.source_id,c.inputs->>'$.likes[0]',''),coalesce(c.project_id,0),
		(SELECT json_group_array(DISTINCT l.name) FROM dream_jobs d JOIN media m ON m.job_id=d.job_id JOIN media_loras l ON l.media_id=m.id WHERE d.card_id=c.id AND d.active=1)
		FROM dream_cards c `+clause+` LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	pool, err := database.Collect(rows, func(rows *sql.Rows) (mixedCandidate, error) {
		var c mixedCandidate
		var loras []byte
		if err := rows.Scan(&c.id, &c.kind, &c.source, &c.model, &c.from, &c.project, &loras); err != nil {
			return c, err
		}
		return c, json.Unmarshal(loras, &c.loras)
	})
	if err != nil || len(pool) == 0 {
		return []wire.Card{}, err
	}
	var picked []mixedCandidate
	if f.seed != "" {
		picked = pickSeeded(pool, limit, f.seed, mixedCandidate.traits)
	} else {
		picked = pickMixed(pool, limit, mixedCandidate.traits)
	}
	ids := make([]int64, len(picked))
	for i, c := range picked {
		ids[i] = c.id
	}
	return ReadCardsByID(ctx, tx, account, ids)
}

func ReadCardsByID(ctx context.Context, tx *sql.Tx, account int64, ids []int64) ([]wire.Card, error) {
	if len(ids) == 0 {
		return []wire.Card{}, nil
	}
	raw, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, CardColumns+`WHERE c.account_id=? AND c.id IN (SELECT value FROM json_each(?))`, account, string(raw))
	if err != nil {
		return nil, err
	}
	list, err := CollectCards(rows)
	if err != nil {
		return nil, err
	}
	byID := make(map[int64]wire.Card, len(list))
	for _, c := range list {
		byID[c.ID] = c
	}
	ordered := make([]wire.Card, 0, len(ids))
	for _, id := range ids {
		if c, ok := byID[id]; ok {
			ordered = append(ordered, c)
		}
	}
	return ordered, nil
}

// EmbedMedia fills each card job's results, and each card's parent, with one query for the page.
func EmbedMedia(ctx context.Context, tx *sql.Tx, account int64, cards []wire.Card) error {
	var ids []int64
	for _, c := range cards {
		for _, j := range c.Jobs {
			ids = append(ids, j.IDs...)
		}
	}
	found, err := items.MediaByID(ctx, tx, account, ids)
	if err != nil {
		return err
	}
	var parents []int64
	for i, c := range cards {
		for j, job := range c.Jobs {
			cards[i].Jobs[j].Media = make([]items.Media, 0, len(job.IDs))
			for _, id := range job.IDs {
				if m, ok := found[id]; ok {
					cards[i].Jobs[j].Media = append(cards[i].Jobs[j].Media, m)
				}
			}
		}
		cards[i].Character, cards[i].Plain = wire.CharacterOf(cards[i]), h3.Shown(c.Prompt)
		if first := firstMedia(c); first != nil && first.ParentID != nil {
			parents = append(parents, *first.ParentID)
		}
	}
	found, err = items.MediaByID(ctx, tx, account, parents)
	if err != nil {
		return err
	}
	for i, c := range cards {
		if first := firstMedia(c); first != nil && first.ParentID != nil {
			if m, ok := found[*first.ParentID]; ok {
				cards[i].Parent = &m
			}
		}
	}
	return nil
}

func firstMedia(c wire.Card) *items.Media {
	for _, j := range c.Jobs {
		if len(j.Media) > 0 {
			return &j.Media[0]
		}
	}
	return nil
}
