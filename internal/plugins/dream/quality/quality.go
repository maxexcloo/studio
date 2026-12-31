// Package quality has a vision model check what Dream made, and steers Dream by what it finds.
package quality

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	"github.com/maxexcloo/studio/internal/plugins/dream/proposals"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/statistics"
	"github.com/maxexcloo/studio/internal/upkeep"
	"github.com/maxexcloo/studio/internal/wording"
)

// Quality: the vision model marks each image Dream made for defects and for how fully it shows
// its prompt. The marks join the image's own record of the model, settings, LoRAs and prompt that
// made it, so Administration can say what works on each model, and with quality-steering Dream
// draws a model whose images keep marking poorly less often.
const (
	qualityDays = 30
	// A model's marks count once qualityAfter of its images are checked.
	qualityAfter = 10
	// A model averaging the middle checked model's marks or more keeps its whole weight; below that
	// it loses a quarter of it a mark, down to qualityFloor. The vision model marks every model within
	// a narrow band, so a fixed mark would only penalise those checked most.
	qualityFloor = .25
	// A report's finding needs findingAfter images on each side, findingGap marks apart.
	findingAfter = 8
	findingGap   = 1.0
	// A placement mark of placementPoor or less keeps its fault for Administration's report.
	placementPoor = 5
	// An image whose check keeps failing is set aside after reviewAttempts, retrying after a doubling
	// delay; images older than reviewFresh, which leaves Upkeep a missed night to catch up on, are
	// caught up at most reviewBackfill a day per account.
	reviewAttempts = 3
	reviewBackfill = 20
	reviewFresh    = 3 * 24 * time.Hour
)

const qualityReply = `"whole": true or false, "fault": "<what is wrong with a body, or none>", "artifacts": 1-10, "anatomy": 1-10, "placement": 1-10, "placement_fault": "<what is wrong with how someone is placed, or none>", "lettering": 1-10, "sharpness": 1-10, "composition": 1-10, "adherence": 1-10`

// qualityCheck asks for an image's marks against the prompt that made it, and—in the same vision
// call when requested—also scores project-brief adherence and writes the gallery title, caption
// and tags so each Dream image needs one vision pass instead of up to three.
func qualityCheck(prompt string, projectBrief *wire.Brief, wantCaption bool) string {
	lines := []string{
		"Check this AI-generated image for faults. Mark each of these from 1 (ruined) to 10 (faultless), judging only what is visible:",
		"- whole: false only where a body is plainly malformed, or someone the prompt has once is there twice. What the prompt or style means, and what is hidden, cropped, touching or reflected, is no fault. In doubt, true.",
		"- artifacts: noise, smears, banding, grid or dot patterns, melted detail, waxy or plastic-looking surfaces.",
		"- anatomy: faces, hands, limbs and proportions are right; 10 when it shows no people or animals.",
		"- placement: each person sits, lies, leans and stands on, in and beside things as a real body could, with their weight on something that can carry it, nothing passing through furniture, walls or another body, and a posture one could hold; 10 when it shows no people or animals.",
		"- lettering: any text in the image is legible and spelled right; 10 when it has none.",
		"- sharpness: the subject is in focus, without unwanted blur or haze.",
		"- composition: the framing and cropping suit the subject.",
		"- adherence: it shows what the prompt describes, with nothing important missing or changed.",
	}
	shape := qualityReply
	if projectBrief != nil {
		lines = append(lines, "- brief_score: how well this image meets the project brief below from 1 (misses it) to 10 (meets it).",
			"- brief_note: one short line on what misses or works against the brief.")
		shape += `, "brief_score": 1-10, "brief_note": "<one short line on what misses or works>"`
	}
	if wantCaption {
		lines = append(lines, gallery.DescriptionFields)
		shape += `, "title": "...", "caption": "...", "tags": ["..."]`
	}
	lines = append(lines, prompts.JSON("{"+shape+"}"), prompts.Data("the prompt and brief below"))
	out := prompts.Lines(lines...) + "\nPrompt: " + prompt
	if projectBrief != nil {
		out += "\n" + strings.Join(projectBrief.Lines(), "\n")
	}
	return out
}

func cleanDescription(title, caption string, tags []string) (items.Description, bool) {
	d := items.Description{
		Title:   wording.Truncate(strings.TrimSpace(title), 80),
		Caption: wording.Truncate(strings.TrimSpace(caption), 600),
		Tags:    []string{},
	}
	seen := map[string]bool{}
	for _, tag := range tags {
		tag = strings.Join(strings.Fields(strings.ToLower(tag)), " ")
		if tag != "" && utf8.RuneCountInString(tag) <= 40 && !seen[tag] && len(d.Tags) < 15 {
			seen[tag] = true
			d.Tags = append(d.Tags, tag)
		}
	}
	return d, d.Caption != ""
}

// briefless is whether a project's image x, on card c, still has no brief score.
const briefless = `(c.project_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dream_members m WHERE m.card_id=c.id AND m.media_id=x.id AND m.ai_score IS NOT NULL))`

// Unchecked selects from the images still waiting for their marks or brief score at time ?1, as c (card) and x (media).
// A character's are looked at as they are made, and the prompt of a change, which Dream no longer makes, says
// only what it changed.
var Unchecked = ` FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id AND d.active
	JOIN jobs j ON j.id=d.job_id JOIN media x ON x.job_id=j.id AND x.deleted_at IS NULL
	WHERE c.kind='image' AND c.source NOT IN ('character','change') AND c.status IN ('ready','decided') AND x.kind='image'
	AND NOT EXISTS(SELECT 1 FROM dream_quality q WHERE q.media_id=x.id
		AND (q.scored_at IS NOT NULL AND NOT ` + briefless + ` OR q.attempts>=` + strconv.Itoa(reviewAttempts) + ` OR q.due>?1))`

// Unreviewed counts the images made lately that wait for a check, everyone's; older ones are caught
// up a few a day.
func (s *Service) Unreviewed(ctx context.Context) (n int, err error) {
	now := time.Now()
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT count(*)`+Unchecked+` AND x.created_at>=?2`, now.UnixMilli(), now.Add(-reviewFresh).UnixMilli()).Scan(&n)
	})
	return n, err
}

// Startup queues the accounts whose images still wait for a check.
func (s *Service) Startup(ctx context.Context) error {
	return s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT DISTINCT c.account_id`+Unchecked, time.Now().UnixMilli())
		if err != nil {
			return err
		}
		ids, err := database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
		for _, id := range ids {
			s.Quality.Signal(id)
		}
		return err
	})
}

// Step checks the account's next image, newest first, then queues the next: one vision
// request with a thumbnail of at most 1 MiB and a structured JSON reply that also performs
// project-brief review and gallery captioning in the same pass when needed. Images older than
// reviewFresh are caught up at most reviewBackfill a day.
func (s *Service) Step(ctx context.Context, account int64) error {
	vision := s.Vision()
	if vision == "" {
		return nil
	}
	ctx = asking.Because(asking.WithJob(ctx, "quality"), vision, statistics.ReasonVision)
	now := time.Now()
	day := now.UTC().Truncate(24 * time.Hour)
	var mediaID, cardID int64
	var prompt string
	var b wire.Brief
	var raw []byte
	var projectImage bool
	var next *int64
	var waiting bool
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var caughtUp int
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM dream_quality q JOIN media x ON x.id=q.media_id
			WHERE x.account_id=? AND q.scored_at>=? AND x.created_at<q.scored_at-?`, account, day.UnixMilli(), reviewFresh.Milliseconds()).Scan(&caughtUp); err != nil {
			return err
		}
		oldest := int64(0)
		if caughtUp >= reviewBackfill {
			oldest = now.Add(-reviewFresh).UnixMilli()
		}
		// The prompt is the one Radiance ran, where trigger words or a rewrite changed what was typed.
		err := tx.QueryRowContext(ctx, `SELECT x.id,c.id,coalesce(nullif(x.settings->>'sent',''),x.prompt),
			coalesce((SELECT p.description FROM dream_projects p WHERE p.id=c.project_id),''),
			coalesce((SELECT p.styles FROM dream_projects p WHERE p.id=c.project_id),''),
			coalesce((SELECT p.avoid FROM dream_projects p WHERE p.id=c.project_id),''),
			coalesce((SELECT p.options FROM dream_projects p WHERE p.id=c.project_id),'{}'),
			`+briefless+Unchecked+
			` AND c.account_id=?2 AND x.created_at>=?3 ORDER BY x.id DESC LIMIT 1`, now.UnixMilli(), account, oldest).
			Scan(&mediaID, &cardID, &prompt, &b.Description, &b.Styles, &b.Avoid, &raw, &projectImage)
		if err == nil && projectImage {
			b.Cast, err = projects.OptionLines(ctx, tx, account, raw)
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		// Wake for the earliest retry, or for tomorrow's catching up.
		if err := tx.QueryRowContext(ctx, `SELECT min(q.due) FROM dream_quality q JOIN media x ON x.id=q.media_id
			WHERE x.account_id=? AND q.attempts<? AND q.due>? AND NOT EXISTS(SELECT 1 FROM dream_jobs d JOIN dream_cards c ON c.id=d.card_id
				WHERE d.job_id=x.job_id AND c.source='character')`, account, reviewAttempts, now.UnixMilli()).Scan(&next); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1`+Unchecked+` AND c.account_id=?2)`, now.UnixMilli(), account).Scan(&waiting)
	})
	if err != nil {
		return err
	}
	if mediaID == 0 {
		if next != nil {
			s.Quality.Schedule(account, time.UnixMilli(*next))
		} else if waiting {
			s.Quality.Schedule(account, day.Add(24*time.Hour))
		}
		return nil
	}
	item, err := s.Store.Items.Media(ctx, account, mediaID)
	if err != nil {
		return err
	}
	var projectBrief *wire.Brief
	if projectImage {
		projectBrief = &b
	}
	var wantCaption bool
	release := func() {}
	defer func() { release() }()
	image, err := s.Media.ThumbnailURL(item, 1<<20)
	var text string
	if err == nil {
		err = s.Background.Do(ctx, upkeep.Vision, vision, func(ctx context.Context) (err error) {
			// The gallery may have captioned it while this waited its turn.
			if s.Gallery != nil && s.Switches.Captions {
				var done func()
				if done, wantCaption = s.Gallery.Claim(ctx, mediaID); wantCaption {
					release = done
				}
			}
			text, err = asking.See(asking.WithJSONObject(ctx), s.Radiance, vision, qualityCheck(core.TrimPrompt(prompt), projectBrief, wantCaption), []string{image})
			return err
		})
	}
	// A busy Radiance holds the check for Background's next turn without counting against it.
	if radiance.Busy(err) && ctx.Err() == nil {
		return core.ErrRetry
	}
	var reply struct {
		wire.Marks
		Artifacts      float64
		Whole          *bool
		Fault          string
		PlacementFault string   `json:"placement_fault"`
		BriefScore     int      `json:"brief_score"`
		BriefNote      string   `json:"brief_note"`
		Title          string   `json:"title"`
		Caption        string   `json:"caption"`
		Tags           []string `json:"tags"`
	}
	if err == nil {
		err = asking.ReplyJSON(text, &reply)
	}
	reply.Artefacts = cmp.Or(reply.Artefacts, reply.Artifacts)
	// A reply with marks but no brief score keeps its marks and is asked again for the score.
	marked := err == nil && reply.Valid()
	// A no counts only with what is wrong.
	malformed := ""
	if marked && reply.Whole != nil && !*reply.Whole {
		malformed = wording.Truncate(cleanNone(reply.Fault), 200)
	}
	reviewed := marked && projectImage && reply.BriefScore >= 1 && reply.BriefScore <= 10
	tryAgain := func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO dream_quality(media_id,attempts,due) VALUES (?1,1,?2)
			ON CONFLICT(media_id) DO UPDATE SET attempts=attempts+1,due=?2+60000*(1<<attempts)`, mediaID, now.Add(time.Minute).UnixMilli())
		return err
	}
	if !marked {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		err = s.Store.Write(ctx, tryAgain)
	} else {
		briefNote := wording.Truncate(strings.TrimSpace(reply.BriefNote), 300)
		err = s.Store.Write(ctx, func(tx *sql.Tx) error {
			// Asked again for its brief score, a picture set aside keeps the marks that say why.
			var stands bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM dream_quality q JOIN dream_cards c ON c.id=?2
				WHERE q.media_id=?1 AND q.scored_at IS NOT NULL AND c.decided_by='dream' AND c.pass_reason='glitch')`, mediaID, cardID).Scan(&stands); err != nil {
				return err
			}
			if !stands {
				if err := saveMarks(ctx, tx, mediaID, reply.Marks, reply.PlacementFault, now); err != nil {
					return err
				}
				if _, err := tx.ExecContext(ctx, "UPDATE dream_quality SET whole=iif(?1!='',0,iif(?2,1,NULL)),fault=?1 WHERE media_id=?3",
					malformed, reply.Whole != nil && *reply.Whole, mediaID); err != nil {
					return err
				}
			}
			if reviewed {
				_, err = tx.ExecContext(ctx, `INSERT INTO dream_members(card_id,media_id,ai_score,ai_note) VALUES (?,?,?,?)
					ON CONFLICT(card_id,media_id) DO UPDATE SET ai_score=excluded.ai_score,ai_note=excluded.ai_note`,
					cardID, mediaID, reply.BriefScore, briefNote)
				return err
			}
			if projectImage {
				return tryAgain(tx)
			}
			return nil
		})
		if err == nil && reviewed {
			plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: cardID, Reviewed: mediaID, AIScore: reply.BriefScore})
			if reply.BriefScore <= proposals.MissScore && s.Proposals != nil {
				s.Proposals.Signal(account)
			}
		}
		if err == nil && wantCaption {
			if desc, ok := cleanDescription(reply.Title, reply.Caption, reply.Tags); ok {
				if saved, derr := s.Store.Items.Describe(ctx, mediaID, s.Gallery.Version(), desc); derr == nil && !saved.Hidden {
					items.MediaUpdated.Publish(s.Publish, saved.AccountID, saved)
				}
			}
		}
		if err == nil && (reply.Placement <= placementRemake || malformed != "") {
			err = s.remake(ctx, account, cardID, item.Model, wrong{misplaced: reply.Placement <= placementRemake, where: cleanNone(reply.PlacementFault), malformed: malformed})
		}
	}
	if err == nil {
		s.Quality.Signal(account)
	}
	return err
}

func saveMarks(ctx context.Context, tx *sql.Tx, media int64, m wire.Marks, fault string, at time.Time) error {
	fault = cleanNone(fault)
	if m.Placement > placementPoor {
		fault = ""
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO dream_quality(media_id,artefacts,anatomy,placement,lettering,sharpness,composition,adherence,placement_fault,scored_at)
		VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(media_id) DO UPDATE SET artefacts=excluded.artefacts,anatomy=excluded.anatomy,
		placement=excluded.placement,lettering=excluded.lettering,sharpness=excluded.sharpness,composition=excluded.composition,
		adherence=excluded.adherence,placement_fault=excluded.placement_fault,scored_at=excluded.scored_at`,
		media, m.Artefacts, m.Anatomy, m.Placement, m.Lettering, m.Sharpness, m.Composition, m.Adherence,
		wording.Truncate(fault, 300), at.UnixMilli())
	return err
}

func cleanNone(text string) string {
	text = strings.TrimSpace(text)
	if bare := strings.TrimSuffix(text, "."); strings.EqualFold(bare, "none") || strings.EqualFold(bare, "n/a") {
		return ""
	}
	return text
}

// checked is one checked image with what made it.
type checked struct {
	model string
	wire.Marks
	loras  bool
	pixels int64
	words  int
	// fault is what was wrong with how someone was placed, when that marked poorly.
	fault string
}

// readChecked reads the images checked over qualityDays, an account's or everyone's (account 0).
func readChecked(ctx context.Context, tx *sql.Tx, account int64) ([]checked, error) {
	rows, err := tx.QueryContext(ctx, `SELECT x.model,q.artefacts,q.anatomy,coalesce(q.placement,0),q.placement_fault,q.lettering,q.sharpness,q.composition,q.adherence,
		EXISTS(SELECT 1 FROM media_loras l WHERE l.media_id=x.id),x.width*x.height,x.prompt
		FROM dream_quality q JOIN media x ON x.id=q.media_id
		WHERE q.scored_at>=?1 AND (?2=0 OR x.account_id=?2)`, time.Now().AddDate(0, 0, -qualityDays).UnixMilli(), account)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (c checked, err error) {
		var prompt string
		err = rows.Scan(&c.model, &c.Artefacts, &c.Anatomy, &c.Placement, &c.fault, &c.Lettering, &c.Sharpness, &c.Composition, &c.Adherence, &c.loras, &c.pixels, &prompt)
		c.words = len(strings.Fields(prompt))
		return c, err
	})
}

// qualityWeights is what each model keeps of its weight in Dream's mix for the account's marks:
// all of it from the median of the models checked enough, or with too few images checked.
func qualityWeights(items []checked) map[string]float64 {
	sums, counts := map[string]float64{}, map[string]int{}
	for _, c := range items {
		sums[c.model] += c.Mean()
		counts[c.model]++
	}
	weights := map[string]float64{}
	var averages []float64
	for model, n := range counts {
		if n >= qualityAfter {
			weights[model] = sums[model] / float64(n)
			averages = append(averages, weights[model])
		}
	}
	if len(averages) == 0 {
		return weights
	}
	slices.Sort(averages)
	median := (averages[(len(averages)-1)/2] + averages[len(averages)/2]) / 2
	for model, average := range weights {
		weights[model] = min(1, max(qualityFloor, 1-(median-average)/4))
	}
	return weights
}

// SteerByQuality gives the mix the account's quality weights when quality-steering is on.
func (s *Service) SteerByQuality(ctx context.Context, tx *sql.Tx, account int64, m *learn.Mix) error {
	if !s.QualitySteering {
		return nil
	}
	items, err := readChecked(ctx, tx, account)
	m.Quality = qualityWeights(items)
	return err
}

// splits are the ways a model's images divide in two, each named for its sides.
var splits = []struct {
	yes, no string
	is      func(checked) bool
}{
	{"loras", "no-loras", func(c checked) bool { return c.loras }},
	{"large", "small", func(c checked) bool { return c.pixels > 1300000 }},
	{"long", "short", func(c checked) bool { return c.words >= 100 }},
}

// qualityReport averages each model's marks and names the settings that marked apart.
func qualityReport(items []checked) []wire.ModelQuality {
	byModel := map[string][]checked{}
	for _, c := range items {
		byModel[c.model] = append(byModel[c.model], c)
	}
	report := []wire.ModelQuality{}
	for model, group := range byModel {
		q := wire.ModelQuality{Model: model, Checked: len(group), Findings: []wire.QualityFinding{}, Faults: []string{}}
		n := float64(len(group))
		var placed float64
		for _, c := range group {
			q.Artefacts += c.Artefacts / n
			q.Anatomy += c.Anatomy / n
			if c.Placement > 0 {
				q.Placement += c.Placement
				placed++
			}
			q.Lettering += c.Lettering / n
			q.Sharpness += c.Sharpness / n
			q.Composition += c.Composition / n
			q.Adherence += c.Adherence / n
		}
		if placed > 0 {
			q.Placement /= placed
		}
		q.Overall = q.Mean()
		poor := slices.DeleteFunc(slices.Clone(group), func(c checked) bool { return c.fault == "" })
		slices.SortStableFunc(poor, func(a, b checked) int { return cmp.Compare(a.Placement, b.Placement) })
		for _, c := range poor[:min(3, len(poor))] {
			q.Faults = append(q.Faults, c.fault)
		}
		for _, split := range splits {
			var yes, no, yesSum, noSum float64
			for _, c := range group {
				if split.is(c) {
					yes, yesSum = yes+1, yesSum+c.Mean()
				} else {
					no, noSum = no+1, noSum+c.Mean()
				}
			}
			if yes < findingAfter || no < findingAfter {
				continue
			}
			if gap := yesSum/yes - noSum/no; gap >= findingGap {
				q.Findings = append(q.Findings, wire.QualityFinding{Better: split.yes, Gap: gap, Of: int(yes), Others: int(no)})
			} else if gap <= -findingGap {
				q.Findings = append(q.Findings, wire.QualityFinding{Better: split.no, Gap: -gap, Of: int(no), Others: int(yes)})
			}
		}
		report = append(report, q)
	}
	slices.SortFunc(report, func(a, b wire.ModelQuality) int { return cmp.Compare(a.Model, b.Model) })
	return report
}

// Report answers Administration's report: every account's checked images by model.
func (s *Service) Report(ctx context.Context, a accounts.Account, _ plugin.None) (wire.QualityAnswer, error) {
	if a.Role != accounts.Administrator {
		return wire.QualityAnswer{}, accounts.ErrForbidden
	}
	var items []checked
	err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		items, err = readChecked(ctx, tx, 0)
		return err
	})
	report := qualityReport(items)
	for i, q := range report {
		report[i].ModelName = modelnames.Of(ctx, s.Store.Models, q.Model)
	}
	return wire.QualityAnswer{Models: report, Steering: s.QualitySteering}, err
}
