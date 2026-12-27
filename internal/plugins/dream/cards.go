package dream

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
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

type card struct {
	ID     int64  `json:"id"`
	Format string `json:"format"`
	// Members is how many results the card holds: a comparison has two or three sides, a set a series.
	Members int `json:"members"`
	// Source names where the idea came from (explore, taste, project, steer, comparison, series,
	// revisit, change, remaster, animate, extend or love); a comparison's Question is what it asks,
	// Axis the setting its sides vary and Subject what they show.
	Source string `json:"source"`
	// SourceGroup is where the card came from as the deck's Filters offer it: a key of sourceGroups.
	SourceGroup string         `json:"sourceGroup,omitempty"`
	Question    string         `json:"question,omitempty"`
	Axis        string         `json:"axis,omitempty"`
	Subject     string         `json:"subject,omitempty"`
	Kind        string         `json:"kind"`
	Status      string         `json:"status"`
	Prompt      string         `json:"prompt"`
	Reason      string         `json:"reason"`
	Error       string         `json:"error,omitempty"`
	Verdict     string         `json:"verdict,omitempty"`
	CreatedAt   int64          `json:"createdAt"`
	SourceID    *int64         `json:"sourceId,omitempty"`
	ParentCard  *int64         `json:"parentCardId,omitempty"`
	Jobs        []cardJob      `json:"jobs"`
	Provider    store.Provider `json:"provider"`
	ProjectID   *int64         `json:"projectId,omitempty"`
	Notes       string         `json:"notes,omitempty"`
	PassReason  string         `json:"passReason,omitempty"`
	// Inputs records why the card was made: its project, the likes and styles drawn and its sides.
	Inputs  json.RawMessage `json:"inputs"`
	Choices []memberState   `json:"choices"`
	// Parent is what the first result was made from, shown as its original.
	Parent *store.Media `json:"parent,omitempty"`
	// clip is what a video card's motion writer is given while it is proposed.
	clip clipWriting
}

// rests reports whether the card must run on a model that is resting (makeJobs): its results' own,
// not one drawn for a new idea.
func (c card) rests(resting map[string]time.Time) bool {
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	models := []string{}
	if slices.Contains([]string{"remaster", "comparison", "extend", "change"}, c.Source) {
		models = append(models, in.Model)
	}
	for _, side := range in.Sides {
		models = append(models, side.Model)
	}
	return slices.ContainsFunc(models, func(m string) bool { return !resting[m].IsZero() })
}

// memberState is one result's verdict and Dream's own review of it against a project brief.
type memberState struct {
	MediaID int64  `json:"mediaId"`
	Choice  string `json:"choice,omitempty"`
	AIScore *int   `json:"aiScore,omitempty"`
	AINote  string `json:"aiNote,omitempty"`
}

type cardJob struct {
	ID        int64  `json:"id"`
	Model     string `json:"model"`
	ModelName string `json:"modelName,omitempty"`
	Family    string `json:"family,omitempty"`
	Label     string `json:"label,omitempty"`
	Status    string `json:"status"`
	Progress  int    `json:"progress"`
	// Media are the job's results in order.
	Media []store.Media `json:"media"`
	ids   []int64
}

type cardPage struct {
	Cards      []card `json:"cards"`
	Total      int    `json:"total"`
	NextCursor string `json:"nextCursor,omitempty"`
	// Facets is what the deck's ready cards of the kind differ by, for its Filters.
	Facets *deckFacets `json:"facets,omitempty"`
}

// deckFacets is what the deck's ready cards differ by, for the deck's Filters.
type deckFacets struct {
	Aspects     []string          `json:"aspects"`
	Families    []string          `json:"families,omitempty"`
	FamilyNames map[string]string `json:"familyNames,omitempty"`
	Formats     []string          `json:"formats"`
	Lengths     []string          `json:"lengths"`
	LoRAs       []string          `json:"loras"`
	ModelNames  map[string]string `json:"modelNames,omitempty"`
	Models      []string          `json:"models"`
	Projects    []int64           `json:"projects"`
	SetAside    int               `json:"setAside,omitempty"`
	Sources     []string          `json:"sources"`
}

// sourceGroups gathers card sources as the deck's Filters offer them.
var sourceGroups = map[string][]string{
	"ideas":       {"explore", "taste", "steer"},
	"likes":       {"love", "revisit", "series", "change", "animate", "remaster", "extend"},
	"comparisons": {"comparison"},
	"projects":    {"project"},
}

func groupOf(source string) string {
	for group, sources := range sourceGroups {
		if slices.Contains(sources, source) {
			return group
		}
	}
	return ""
}

// deckFilter narrows the deck: by kind, status, aspect, family, format, video length, LoRA, source,
// model and project, oldest first or mixed (optionally seeded) if asked.
type deckFilter struct {
	kind, status, aspect, family, format, length, lora, source, model, seed string
	familyModels, familyPrefixes                                            []string
	project                                                                 int64
	oldest, mixed                                                           bool
}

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

// mixedDeck is n of the ready cards (newest first), old and new: the newest half and the rest
// spread evenly through the older ones, taken in turn from each, each unlike the one before it
// where one is left (in kind, where it came from and model).
func mixedDeck(cards []card, n int) []card {
	return pickMixed(cards, n, func(c card) string {
		model := ""
		if len(c.Jobs) > 0 {
			model = c.Jobs[0].Model
		}
		return c.Kind + "|" + groupOf(c.Source) + "|" + model
	})
}

func pickMixed[T any](cards []T, n int, key func(T) string) []T {
	if len(cards) <= n {
		return interleave(cards, nil, key)
	}
	newer, older := cards[:n/2], cards[n/2:]
	picked := make([]T, 0, n-n/2)
	for i := range n - n/2 {
		picked = append(picked, older[i*len(older)/(n-n/2)])
	}
	return interleave(newer, picked, key)
}

// interleave takes from a and b in turn, each time the first card unlike the last taken, or the
// first where none is.
func interleave[T any](a, b []T, key func(T) string) []T {
	a, b = slices.Clone(a), slices.Clone(b)
	out := make([]T, 0, len(a)+len(b))
	for turn := 0; len(a)+len(b) > 0; turn++ {
		from := &a
		if turn%2 == 1 && len(b) > 0 || len(a) == 0 {
			from = &b
		}
		i := 0
		if len(out) > 0 {
			last := key(out[len(out)-1])
			if j := slices.IndexFunc(*from, func(c T) bool { return key(c) != last }); j >= 0 {
				i = j
			}
		}
		out = append(out, (*from)[i])
		*from = slices.Delete(*from, i, i+1)
	}
	return out
}

// mixSeed derives an affine permutation modulo the prime 4294967311, matching store.Gallery's Shuffle.
func mixSeed(seed string) (uint64, uint64) {
	sum := sha256.Sum256([]byte(seed))
	return 1 + uint64(binary.BigEndian.Uint32(sum[:4]))%4294967310, uint64(binary.BigEndian.Uint32(sum[4:8]))
}

// pickSeeded orders pool deterministically by seed, then takes up to n cards keeping consecutive
// cards unlike each other where another remains.
func pickSeeded(pool []mixedCandidate, n int, seed string, key func(mixedCandidate) string) []mixedCandidate {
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
		i := 0
		if len(out) > 0 {
			last := key(out[len(out)-1])
			if j := slices.IndexFunc(ordered, func(c mixedCandidate) bool { return key(c) != last }); j >= 0 {
				i = j
			}
		}
		out = append(out, ordered[i])
		ordered = slices.Delete(ordered, i, i+1)
	}
	return out
}

// apart counts only actual comparisons apart from the feed's other ready cards, against
// comparisonUnseen, so multi-result love pairs and series sets never starve comparisons.
const apart = `(c.source='comparison')`

type cardQuery struct {
	Kind    string `json:"-" query:"kind"`
	Status  string `json:"-" query:"status"`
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

// cards is the Dream feed: the ready cards, comparisons and sets among them; the unfinished ones are
// counted apart.
func (s *service) cards(ctx context.Context, a store.Account, in cardQuery) (cardPage, error) {
	return s.cardsView(ctx, a, "active", 0, in)
}

type resultsQuery struct {
	named
	cardQuery
}

func (s *service) projectResults(ctx context.Context, a store.Account, in resultsQuery) (cardPage, error) {
	if in.ID <= 0 {
		return cardPage{}, plugin.ToolError{Message: "Invalid Dream project"}
	}
	return s.cardsView(ctx, a, "project", in.ID, in.cardQuery)
}

func (s *service) cardsView(ctx context.Context, a store.Account, view string, projectID int64, q cardQuery) (cardPage, error) {
	const limit = 20
	if !slices.Contains([]string{"", "mixed", "newest", "oldest"}, q.Sort) {
		return cardPage{}, plugin.ToolError{Message: "Choose mixed, newest or oldest"}
	}
	f := deckFilter{
		kind:    q.Kind,
		status:  q.Status,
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
		return cardPage{}, plugin.ToolError{Message: "Choose image or video"}
	}
	if f.status != "" && f.status != "discarded" {
		return cardPage{}, plugin.ToolError{Message: "Choose discarded"}
	}
	if _, ok := cardAspects[f.aspect]; f.aspect != "" && !ok {
		return cardPage{}, plugin.ToolError{Message: "Choose landscape, portrait or square"}
	}
	if f.format != "" && !slices.Contains(cardFormats, f.format) {
		return cardPage{}, plugin.ToolError{Message: "Choose single, pair or set"}
	}
	if _, ok := cardLengths[f.length]; f.length != "" && !ok {
		return cardPage{}, plugin.ToolError{Message: "Choose short, medium, long or extended"}
	}
	if _, ok := sourceGroups[f.source]; f.source != "" && !ok {
		return cardPage{}, plugin.ToolError{Message: "Choose ideas, likes, comparisons or projects"}
	}
	if q.Project != "" && view == "active" {
		number, err := strconv.ParseInt(q.Project, 10, 64)
		if err != nil || number <= 0 {
			return cardPage{}, plugin.ToolError{Message: "Invalid Dream project"}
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
			return cardPage{}, plugin.ToolError{Message: "Invalid Dream card cursor"}
		}
		cursor = number
	}
	var modelFamilies library.ModelFamilies
	if view == "active" || f.family != "" {
		modelFamilies = library.LoadModelFamilies(ctx, s.Radiance, s.Store)
		if f.family != "" {
			f.familyModels, f.familyPrefixes = modelFamilies.Resolve([]string{f.family})
		}
	}
	nameOf := radiance.ModelNamer(ctx, s.Store)
	out := cardPage{Cards: []card{}}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		if projectID != 0 {
			if _, err := getProject(ctx, tx, a.ID, projectID); err != nil {
				return err
			}
		}
		var undone []card
		if view == "active" && f.status == "" {
			if undone, err = readUndoneCards(ctx, tx, a.ID, f, cursor, limit); err != nil {
				return err
			}
		}
		if len(undone) >= limit {
			out.Cards = undone[:limit]
		} else if f.mixed {
			if out.Cards, err = readMixedCards(ctx, tx, a.ID, view, f, cursor, limit); err != nil {
				return err
			}
		} else if out.Cards, err = readCards(ctx, tx, a.ID, view, f, cursor, limit+1); err != nil {
			return err
		}
		if len(undone) > 0 && len(undone) < limit {
			seen := make(map[int64]bool, len(undone))
			for _, c := range undone {
				seen[c.ID] = true
			}
			merged := slices.Clone(undone)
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
			if out.Facets, err = readFacets(ctx, tx, a.ID, f.kind, f.status, f.family, modelFamilies, nameOf); err != nil {
				return err
			}
		}
		return embedMedia(ctx, tx, a.ID, out.Cards)
	})
	if err != nil {
		return cardPage{}, err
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
func nameCards(cards []card, families library.ModelFamilies, nameOf func(string) string) {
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

// setAsideSQL matches cards Dream itself set aside whose discarded results still exist.
const setAsideSQL = `c.status='decided' AND c.decided_by='dream' AND EXISTS (SELECT 1 FROM dream_members dm JOIN media m ON m.id=dm.media_id WHERE dm.card_id=c.id AND dm.choice='pass' AND m.hidden AND m.deleted_at IS NULL)`

// readFacets reads what the deck's cards of a kind differ by, and counts any Dream set aside.
func readFacets(ctx context.Context, tx *sql.Tx, account int64, kind, status, family string, families library.ModelFamilies, nameOf func(string) string) (*deckFacets, error) {
	statusSQL := "c.status='ready'"
	if status == "discarded" {
		statusSQL = setAsideSQL
	}
	rows, err := tx.QueryContext(ctx, `SELECT DISTINCT c.source,c.format,coalesce(c.project_id,0),coalesce(j.model,''),
		coalesce(m.width,0),coalesce(m.height,0),coalesce(m.duration,0),coalesce(m.kind,'')
		FROM dream_cards c
		LEFT JOIN dream_jobs d ON d.card_id=c.id AND d.active=1
		LEFT JOIN jobs j ON j.id=d.job_id
		LEFT JOIN media m ON m.job_id=d.job_id AND m.deleted_at IS NULL
		WHERE c.account_id=?1 AND `+statusSQL+` AND (?2='' OR c.kind=?2)`, account, kind)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := deckFacets{
		Aspects:  []string{},
		Formats:  []string{},
		Lengths:  []string{},
		LoRAs:    []string{},
		Models:   []string{},
		Projects: []int64{},
		Sources:  []string{},
	}
	for rows.Next() {
		var source, format, model, mediaKind string
		var project int64
		var width, height int
		var duration float64
		if err := rows.Scan(&source, &format, &project, &model, &width, &height, &duration, &mediaKind); err != nil {
			return nil, err
		}
		if g := groupOf(source); g != "" && !slices.Contains(out.Sources, g) {
			out.Sources = append(out.Sources, g)
		}
		if format != "" && !slices.Contains(out.Formats, format) {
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
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	loraRows, err := tx.QueryContext(ctx, `SELECT DISTINCT l.name FROM dream_cards c
		JOIN dream_jobs d ON d.card_id=c.id AND d.active=1
		JOIN media m ON m.job_id=d.job_id AND m.deleted_at IS NULL
		JOIN media_loras l ON l.media_id=m.id
		WHERE c.account_id=?1 AND `+statusSQL+` AND (?2='' OR c.kind=?2)
		ORDER BY l.name`, account, kind)
	if err != nil {
		return nil, err
	}
	defer loraRows.Close()
	for loraRows.Next() {
		var name string
		if err := loraRows.Scan(&name); err != nil {
			return nil, err
		}
		if name != "" {
			out.LoRAs = append(out.LoRAs, name)
		}
	}
	if err := loraRows.Err(); err != nil {
		return nil, err
	}
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM dream_cards c
		WHERE c.account_id=?1 AND `+setAsideSQL+` AND (?2='' OR c.kind=?2)`, account, kind).Scan(&out.SetAside); err != nil {
		return nil, err
	}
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

const cardColumns = `SELECT c.id,c.format,c.members,c.source,c.question,c.axis,c.subject,c.kind,c.status,c.prompt,c.reason,c.error,c.verdict,c.created_at,c.source_id,c.parent_card,
	c.provider,c.project_id,c.notes,c.pass_reason,c.inputs,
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
		if f.status == "discarded" {
			where = append(where, setAsideSQL)
		} else {
			where = append(where, "c.status='ready'")
		}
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
		where = append(where, "c.format=?")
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

func collectCards(rows *sql.Rows) ([]card, error) {
	return store.Collect(rows, func(rows *sql.Rows) (card, error) {
		var c card
		var jobs, choices, inputs []byte
		if err := rows.Scan(&c.ID, &c.Format, &c.Members, &c.Source, &c.Question, &c.Axis, &c.Subject, &c.Kind, &c.Status, &c.Prompt, &c.Reason, &c.Error, &c.Verdict, &c.CreatedAt, &c.SourceID, &c.ParentCard,
			&c.Provider, &c.ProjectID, &c.Notes, &c.PassReason, &inputs, &jobs, &choices); err != nil {
			return c, err
		}
		c.Inputs, c.SourceGroup = inputs, groupOf(c.Source)
		var jobRows []struct {
			cardJob
			MediaIDs []int64 `json:"mediaIds"`
		}
		if err := json.Unmarshal(jobs, &jobRows); err != nil {
			return c, err
		}
		c.Jobs = make([]cardJob, len(jobRows))
		for i, r := range jobRows {
			c.Jobs[i], c.Jobs[i].ids = r.cardJob, r.MediaIDs
		}
		if err := json.Unmarshal(choices, &c.Choices); err != nil {
			return c, err
		}
		return c, nil
	})
}

func readUndoneCards(ctx context.Context, tx *sql.Tx, account int64, f deckFilter, cursor int64, limit int) ([]card, error) {
	where, args := cardsWhereSQL(account, "active", f, cursor)
	args = append(args, limit)
	rows, err := tx.QueryContext(ctx, cardColumns+where+` AND c.undone_at IS NOT NULL ORDER BY c.undone_at DESC, c.id DESC LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	return collectCards(rows)
}

func readCards(ctx context.Context, tx *sql.Tx, account int64, view string, f deckFilter, cursor int64, limit int) ([]card, error) {
	clause, args := cardsFilterSQL(account, view, f, cursor)
	args = append(args, limit)
	rows, err := tx.QueryContext(ctx, cardColumns+clause+` LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	return collectCards(rows)
}

type mixedCandidate struct {
	id     int64
	kind   string
	source string
	model  string
}

func readMixedCards(ctx context.Context, tx *sql.Tx, account int64, view string, f deckFilter, cursor int64, limit int) ([]card, error) {
	clause, args := cardsFilterSQL(account, view, f, cursor)
	args = append(args, mixedPool)
	rows, err := tx.QueryContext(ctx, `SELECT c.id,c.kind,c.source,
		coalesce((SELECT j.model FROM dream_jobs d JOIN jobs j ON j.id=d.job_id WHERE d.card_id=c.id AND d.active=1 ORDER BY j.id LIMIT 1),'')
		FROM dream_cards c `+clause+` LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	pool, err := store.Collect(rows, func(rows *sql.Rows) (mixedCandidate, error) {
		var c mixedCandidate
		return c, rows.Scan(&c.id, &c.kind, &c.source, &c.model)
	})
	if err != nil || len(pool) == 0 {
		return []card{}, err
	}
	key := func(c mixedCandidate) string {
		return c.kind + "|" + groupOf(c.source) + "|" + c.model
	}
	var picked []mixedCandidate
	if f.seed != "" {
		picked = pickSeeded(pool, limit, f.seed, key)
	} else {
		picked = pickMixed(pool, limit, key)
	}
	ids := make([]int64, len(picked))
	for i, c := range picked {
		ids[i] = c.id
	}
	return readCardsByID(ctx, tx, account, ids)
}

func readCardsByID(ctx context.Context, tx *sql.Tx, account int64, ids []int64) ([]card, error) {
	if len(ids) == 0 {
		return []card{}, nil
	}
	raw, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, cardColumns+`WHERE c.account_id=? AND c.id IN (SELECT value FROM json_each(?))`, account, string(raw))
	if err != nil {
		return nil, err
	}
	list, err := collectCards(rows)
	if err != nil {
		return nil, err
	}
	byID := make(map[int64]card, len(list))
	for _, c := range list {
		byID[c.ID] = c
	}
	ordered := make([]card, 0, len(ids))
	for _, id := range ids {
		if c, ok := byID[id]; ok {
			ordered = append(ordered, c)
		}
	}
	return ordered, nil
}

// embedMedia fills each card job's results, and each card's parent, with one query for the page.
func embedMedia(ctx context.Context, tx *sql.Tx, account int64, cards []card) error {
	var ids []int64
	for _, c := range cards {
		for _, j := range c.Jobs {
			ids = append(ids, j.ids...)
		}
	}
	found, err := store.MediaByID(ctx, tx, account, ids)
	if err != nil {
		return err
	}
	var parents []int64
	for i, c := range cards {
		for j, job := range c.Jobs {
			cards[i].Jobs[j].Media = make([]store.Media, 0, len(job.ids))
			for _, id := range job.ids {
				if m, ok := found[id]; ok {
					cards[i].Jobs[j].Media = append(cards[i].Jobs[j].Media, m)
				}
			}
		}
		if first := firstMedia(c); first != nil && first.ParentID != nil {
			parents = append(parents, *first.ParentID)
		}
	}
	found, err = store.MediaByID(ctx, tx, account, parents)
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

func firstMedia(c card) *store.Media {
	for _, j := range c.Jobs {
		if len(j.Media) > 0 {
			return &j.Media[0]
		}
	}
	return nil
}
