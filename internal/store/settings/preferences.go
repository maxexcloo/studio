package settings

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// PreferencesPatched carries only the settings a change set (Preferences.Only), so a switch or a last
// seen time doesn't send every preset and an unsent message again. PreferencesChanged carries them all
// and replaces what the browser holds, as a reset needs and as pages opened before this event expect.
var PreferencesPatched = events.Of[Preferences]("preferences.patched")

// Preferences are the account's own settings; a patch changes only the fields it sets. A field
// with a tool tag is one Chat and MCP may change, described by the tag.
type Preferences struct {
	// Appearance holds the header's Appearance settings; a patch changes only the settings it sets.
	Appearance *Appearance `json:"appearance,omitempty"`
	// ChatDraft is the message being written for a new chat, so it follows the account across devices.
	ChatDraft *string `json:"chatDraft,omitempty"`
	// ChatInstructions are Settings › Models' Chat Instructions, which each new chat starts with.
	ChatInstructions *string `json:"chatInstructions,omitempty"`
	// ChatPresets are saved chat setups a new chat can start from, by name.
	ChatPresets *[]ChatPreset `json:"chatPresets,omitempty"`
	// ChatMemory is what the person asked Chat to remember across chats, one line each, which every
	// chat reads.
	ChatMemory *string `json:"chatMemory,omitempty"`
	// ChatReadFrom is when unread tracking began, in milliseconds: a conversation never viewed is
	// unread only for what changed after it.
	ChatReadFrom int64 `json:"chatReadFrom,omitempty"`
	// CompactDays lets gallery days too small for a row share one, each keeping its heading;
	// unset means off.
	CompactDays *bool `json:"compactDays,omitempty" tool:"Let short gallery days share a row."`
	// DraftBulkImages chooses how liked bulk draft images upgrade: off (the default), upscale or remake.
	DraftBulkImages *DraftMode `json:"draftBulkImages,omitempty" tool:"How liked bulk draft images upgrade: off (default) keeps them as made, upscale or remake."`
	// DraftBulkMin is the minimum number of images in a run to create as ~1K drafts: 0 (off), 10, 20, 40 or 80.
	DraftBulkMin *int `json:"draftBulkMin,omitempty" tool:"Minimum images in a run to create as ~1K drafts: 0 (off), 10, 20, 40 or 80."`
	// EnterToGenerate sends the composer's prompt on Enter, with Shift+Enter for a new line; unset
	// means on.
	EnterToGenerate *bool `json:"enterToGenerate,omitempty" tool:"Enter sends the composer's prompt."`
	// Enhance is the Improve Prompt style that rewrites the account's prompts before they run,
	// unless a run chooses its own; unset is DefaultEnhance and off sends them as written.
	Enhance string `json:"enhance,omitempty" tool:"Improve Prompt style ID for prompts typed in Studio; unset, improve:enhance; off sends them as written."`
	// EnhanceAddOns are the Enhance add-ons ticked for those prompts (see AddOnGuides); unset
	// means DefaultAddOns, or Follow Guides alone with Enhance off.
	EnhanceAddOns *[]string `json:"enhanceAddOns,omitempty" tool:"Enhance add-ons for prompts typed in Studio: guides (follow the model's guide), negative (write a negative prompt) or Improve Prompt add-on style IDs; unset, guides, negative and improve:fix, or guides alone while enhance is off."`
	// WorkOverrides are the account's own Settings › Models.
	WorkOverrides
	// Modifiers are the Animate menu's ticked modifier styles; UpscaleSize is the Upscale menu's size
	// ("2x" or a long side); unset takes 4x.
	// UpscaleStrength is its strength, 0 to 1, on an engine that takes one; unset is full strength.
	Modifiers       *[]string `json:"modifiers,omitempty" tool:"Animate modifier style IDs ticked by default."`
	UpscaleSize     *string   `json:"upscaleSize,omitempty" tool:"Upscale menu's size: 2x or a long side."`
	UpscaleStrength *float64  `json:"upscaleStrength,omitempty" tool:"Upscale menu's strength, 0 to 1, on an upscaler that takes one: lower blends the original back in, softening detail; unset is 1."`
	// PromptHistory records submitted prompts for Recent; unset means off.
	PromptHistory *bool `json:"promptHistory,omitempty" tool:"Keep submitted prompts in Recent."`
	// SeenAudio, SeenImages and SeenVideos are when each gallery's newest items were last in view,
	// in milliseconds; later items are unseen.
	SeenAudio  *int64 `json:"seenAudio,omitempty"`
	SeenImages *int64 `json:"seenImages,omitempty"`
	SeenVideos *int64 `json:"seenVideos,omitempty"`
	// ReviewFirst shows a prompt the assistant writes (a change, a motion or Enhance's rewrite) for
	// review before it runs; unset means yes.
	ReviewFirst *bool `json:"reviewFirst,omitempty" tool:"Show a prompt the assistant writes, to check it before it runs."`
	// TileActions, TileBadges, TileCaptions and TileDifferences are how gallery tiles show their
	// menu and buttons, their badges, their captions and what sets them apart from their run; unset
	// takes the gallery's default.
	TileActions     *TileShow `json:"tileActions,omitempty" tool:"Show gallery tiles' menu and buttons: always, hover or never."`
	TileBadges      *TileShow `json:"tileBadges,omitempty" tool:"Show gallery tiles' badges: always, hover or never."`
	TileCaptions    *TileShow `json:"tileCaptions,omitempty" tool:"Show gallery tiles' captions: always, hover or never."`
	TileDifferences *TileShow `json:"tileDifferences,omitempty" tool:"Show what sets gallery tiles apart from their run: always or never."`
}

// ChatPreset is a saved setup of a text model, for chats and Studio's own writing: its model,
// thinking, standing instructions, Variety, sampling and, for chats alone, Enhance and outside servers.
type ChatPreset struct {
	Name         string `json:"name"`
	Model        string `json:"model"`
	Thinking     string `json:"thinking,omitempty"`
	Instructions string `json:"instructions,omitempty"`
	Variety      string `json:"variety,omitempty"`
	// Enhance and EnhanceAddOns are, for chats alone, how what they write is enhanced (see ChatAddOns):
	// an empty level is off, and unset add-ons follow the account's Follow Guides.
	Enhance       string    `json:"enhance,omitempty"`
	EnhanceAddOns *[]string `json:"enhanceAddOns,omitempty"`
	Servers       []string  `json:"servers,omitempty"`
	// FallbackModel answers in the model's place, set up the same, where it fails or refuses.
	FallbackModel string `json:"fallbackModel,omitempty"`
	// Temperature, 0 to 2, and TopP, above 0 to 1, are how freely it writes; unset leaves each to
	// the model or the work at hand.
	Temperature *float64 `json:"temperature,omitempty"`
	TopP        *float64 `json:"topP,omitempty"`
	// Uncensored presets are listed only to accounts with Uncensored Models access.
	Uncensored bool `json:"uncensored,omitempty"`
}

// DraftMode is how bulk image creations draft at ~1K and promote liked results to higher resolution.
type DraftMode string

const (
	DraftModeOff     DraftMode = "off"
	DraftModeUpscale DraftMode = "upscale"
	DraftModeRemake  DraftMode = "remake"
)

// Choices lists every DraftMode.
func (DraftMode) Choices() []DraftMode {
	return []DraftMode{DraftModeOff, DraftModeUpscale, DraftModeRemake}
}

// TileShow is when a part of a tile shows: always, while the tile is hovered, or never.
type TileShow string

const (
	TileShowAlways TileShow = "always"
	TileShowHover  TileShow = "hover"
	TileShowNever  TileShow = "never"
)

// Choices lists every TileShow.
func (TileShow) Choices() []TileShow {
	return []TileShow{TileShowAlways, TileShowHover, TileShowNever}
}

// Appearance is how the app looks for the account; each unset setting takes its default.
type Appearance struct {
	// Accent replaces the preset's brand colour; unset or studio keeps the preset's own.
	Accent *Accent `json:"accent,omitempty"`
	// ColourScheme is light, dark, black (dark on a pure black page for OLED screens) or the device's; unset means auto.
	ColourScheme *ColourScheme `json:"colourScheme,omitempty"`
	// Density is how tightly controls are spaced; unset or theme keeps the preset's own.
	Density *Density `json:"density,omitempty"`
	// Motion is how fast animations run; unset means fast.
	Motion *Motion `json:"motion,omitempty"`
	// Size is how large text and controls are; unset means small.
	Size *Size `json:"size,omitempty"`
	// Preset is the app's theme; unset means studio.
	Preset *Preset `json:"preset,omitempty"`
	// Width is a full-width or fixed-width workspace on wide screens; unset means full.
	Width *Width `json:"width,omitempty"`
}

type Preset string

const (
	PresetBloom    Preset = "bloom"
	PresetDarkroom Preset = "darkroom"
	PresetDeepSea  Preset = "deepsea"
	PresetStudio   Preset = "studio"
)

// Choices lists every Preset.
func (Preset) Choices() []Preset {
	return []Preset{PresetBloom, PresetDarkroom, PresetDeepSea, PresetStudio}
}

type Accent string

const (
	AccentStudio Accent = "studio"
	AccentBlue   Accent = "blue"
	AccentCyan   Accent = "cyan"
	AccentGrape  Accent = "grape"
	AccentGreen  Accent = "green"
	AccentOrange Accent = "orange"
	AccentPink   Accent = "pink"
	AccentRed    Accent = "red"
	AccentTeal   Accent = "teal"
	AccentViolet Accent = "violet"
)

// Choices lists every Accent.
func (Accent) Choices() []Accent {
	return []Accent{AccentStudio, AccentBlue, AccentCyan, AccentGrape, AccentGreen, AccentOrange, AccentPink, AccentRed, AccentTeal, AccentViolet}
}

type ColourScheme string

const (
	ColourSchemeAuto  ColourScheme = "auto"
	ColourSchemeLight ColourScheme = "light"
	ColourSchemeDark  ColourScheme = "dark"
	ColourSchemeBlack ColourScheme = "black"
)

// Choices lists every ColourScheme.
func (ColourScheme) Choices() []ColourScheme {
	return []ColourScheme{ColourSchemeAuto, ColourSchemeLight, ColourSchemeDark, ColourSchemeBlack}
}

type Density string

const (
	DensityTheme       Density = "theme"
	DensityCompact     Density = "compact"
	DensityStandard    Density = "standard"
	DensityComfortable Density = "comfortable"
)

// Choices lists every Density.
func (Density) Choices() []Density {
	return []Density{DensityTheme, DensityCompact, DensityStandard, DensityComfortable}
}

type Size string

const (
	SizeSmall    Size = "small"
	SizeStandard Size = "standard"
	SizeLarge    Size = "large"
)

// Choices lists every Size.
func (Size) Choices() []Size {
	return []Size{SizeSmall, SizeStandard, SizeLarge}
}

type Width string

const (
	WidthFull  Width = "full"
	WidthFixed Width = "fixed"
)

// Choices lists every Width.
func (Width) Choices() []Width {
	return []Width{WidthFull, WidthFixed}
}

type Motion string

const (
	MotionOff      Motion = "off"
	MotionFast     Motion = "fast"
	MotionStandard Motion = "standard"
)

// Choices lists every Motion.
func (Motion) Choices() []Motion {
	return []Motion{MotionOff, MotionFast, MotionStandard}
}

// Only is these preferences with just the ones a patch sets, each as it now stands.
func (p Preferences) Only(patch Preferences) Preferences {
	keepSet(reflect.ValueOf(&p).Elem(), reflect.ValueOf(patch))
	return p
}

func keepSet(fields, patch reflect.Value) {
	for i := range patch.NumField() {
		if patch.Type().Field(i).Anonymous {
			keepSet(fields.Field(i), patch.Field(i))
		} else if patch.Field(i).IsZero() {
			fields.Field(i).SetZero()
		}
	}
}

// ErrPreferences explains what a preference accepts.
var ErrPreferences = errors.New("Set each preference to one of its choices")

// DraftThreshold returns the minimum image count to draft at ~1K, 0 when off.
func (p Preferences) DraftThreshold() int {
	if p.DraftBulkMin == nil {
		return 0
	}
	return *p.DraftBulkMin
}

// DraftUpgrade is how liked bulk drafts upgrade: not at all unless the account chose a way.
func (p Preferences) DraftUpgrade() DraftMode {
	if p.DraftBulkImages == nil {
		return DraftModeOff
	}
	return *p.DraftBulkImages
}

func draftMinValid(v *int) bool {
	return v == nil || *v == 0 || *v == 10 || *v == 20 || *v == 40 || *v == 80
}

// Valid reports whether every set preference holds one of its choices.
func (p Preferences) Valid() bool {
	return (p.Appearance == nil || p.Appearance.Valid()) && len(p.Enhance) <= 200 && p.WorkOverrides.Valid() && p.menusValid() &&
		choice(p.DraftBulkImages) && draftMinValid(p.DraftBulkMin) && choice(p.TileActions) && choice(p.TileBadges) && choice(p.TileCaptions) &&
		choice(p.TileDifferences) && (p.TileDifferences == nil || *p.TileDifferences != TileShowHover)
}

// MaxChatInstructions bounds a chat's own instructions and MaxChatDraft an unsent message, in bytes.
const (
	MaxChatInstructions = 16384
	MaxChatDraft        = 1 << 17
)

func (p Preferences) menusValid() bool {
	return (p.ChatInstructions == nil || len(*p.ChatInstructions) <= MaxChatInstructions) && (p.ChatMemory == nil || len(*p.ChatMemory) <= MaxChatInstructions) && (p.ChatDraft == nil || len(*p.ChatDraft) <= MaxChatDraft) &&
		(p.ChatPresets == nil || PresetsValid(*p.ChatPresets)) &&
		(p.UpscaleSize == nil || shortID(*p.UpscaleSize)) &&
		(p.UpscaleStrength == nil || *p.UpscaleStrength >= 0 && *p.UpscaleStrength <= 1) &&
		(p.Modifiers == nil || len(*p.Modifiers) <= 100 && !slices.ContainsFunc(*p.Modifiers, func(m string) bool { return !shortID(m) })) &&
		(p.EnhanceAddOns == nil || len(*p.EnhanceAddOns) <= 100 && !slices.ContainsFunc(*p.EnhanceAddOns, func(m string) bool { return !shortID(m) }))
}

// The Enhance add-ons that aren't Library styles: AddOnGuides follows the model's prompting guide,
// in the writer and with the guide's negative prompt; AddOnNegative has Enhance write a negative
// prompt where none was typed.
const (
	AddOnGuides   = "guides"
	AddOnNegative = "negative"
	// AddOnGuideNegative keeps a guide's negative prompt on work that doesn't follow the guide. Studio
	// adds it to the work of a chat with Follow Guides off; nobody picks it.
	AddOnGuideNegative = "guide-negative"
)

// AddOnWrites reports whether an add-on has the writer write something; the guides' only steer.
func AddOnWrites(id string) bool { return id != AddOnGuides && id != AddOnGuideNegative }

// Rewrites reports whether an Enhance level and add-ons rewrite prompts, rather than only give them
// negative prompts.
func Rewrites(level string, addOns []string) bool {
	return level != "" && level != EnhanceOff || slices.ContainsFunc(addOns, func(id string) bool { return AddOnWrites(id) && id != AddOnNegative })
}

// ChatAddOns are the Enhance add-ons a chat runs with: its own, else Follow Guides alone where the
// account has it. Chat's model has written its prompts already, so nothing that writes starts on.
func (p Preferences) ChatAddOns(own *[]string) []string {
	switch {
	case own != nil:
		return append([]string{}, *own...)
	case p.FollowsGuides(nil):
		return []string{AddOnGuides}
	}
	return []string{}
}

// shortID reports whether an ID is one a setting may hold.
func shortID(v string) bool { return len(v) <= 256 && strings.TrimSpace(v) == v }

// AddOnsValid reports whether Enhance add-ons, nil for none chosen, are few and named by ID.
func AddOnsValid(addOns *[]string) bool {
	return addOns == nil || len(*addOns) <= 100 && !slices.ContainsFunc(*addOns, func(id string) bool { return id == "" || !shortID(id) })
}

// EnhanceValid reports whether a chat's Enhance level and add-ons are ones it may hold.
func EnhanceValid(level string, addOns *[]string) bool { return shortID(level) && AddOnsValid(addOns) }

// FollowsGuides reports whether what is written for the account follows prompting guides, where own
// are the add-ons a chat chose for itself, nil for the account's.
func (p Preferences) FollowsGuides(own *[]string) bool {
	if own == nil {
		own = p.EnhanceAddOns
	}
	return own == nil || slices.Contains(*own, AddOnGuides)
}

// EnhanceGuides is the Enhance level that isn't a Library style: it keeps a finished prompt's scene and
// adapts only its form to the model's prompting guide.
const EnhanceGuides = "guides"

// EnhanceOff is the Enhance level that sends a prompt as written.
const EnhanceOff = "off"

// DefaultEnhance and DefaultAddOns, comma-separated, are the Enhance level and add-ons of an
// account that never chose.
const (
	DefaultEnhance = "improve:enhance"
	DefaultAddOns  = AddOnGuides + "," + AddOnNegative + ",improve:fix"
)

// AddOns are the account's Enhance add-ons beside a level, "" for off, which sends the prompt as
// written unless they chose add-ons.
func (p Preferences) AddOns(level string) []string {
	if p.EnhanceAddOns == nil {
		if level == "" {
			return []string{AddOnGuides}
		}
		return strings.Split(DefaultAddOns, ",")
	}
	return append([]string{}, *p.EnhanceAddOns...)
}

// ErrPresetHidden refuses a preset named as one the account can't see.
var ErrPresetHidden = errors.New("An uncensored preset your account can't use has this name")

// ShownPresets are the presets the account may see and use.
func ShownPresets(a accounts.Account, presets []ChatPreset) []ChatPreset {
	return slices.DeleteFunc(slices.Clone(presets), func(p ChatPreset) bool {
		return p.Uncensored && !a.Access.Features["uncensoredModels"]
	})
}

// What a chat or preset may set, "" for the default. Thinkings are least first, by the names Radiance and cloud
// providers give a reasoning effort, but for off, which they call none.
var (
	Thinkings = []string{"", "off", "minimal", "low", "medium", "high", "xhigh", "max"}
	Varieties = []string{"", "low", "high"}
)

// PresetsValid reports whether chat presets are few, named once each and within a chat's limits.
func PresetsValid(presets []ChatPreset) bool {
	names := map[string]bool{}
	for _, p := range presets {
		name := strings.ToLower(p.Name)
		if p.Name == "" || len(p.Name) > 60 || strings.TrimSpace(p.Name) != p.Name || names[name] || len(p.Model) > 256 ||
			len(p.Instructions) > MaxChatInstructions || len(p.Servers) > 50 ||
			!slices.Contains(Thinkings, p.Thinking) || !slices.Contains(Varieties, p.Variety) || !EnhanceValid(p.Enhance, p.EnhanceAddOns) || !p.samples() ||
			!validModel(p.FallbackModel) || IsPreset(p.Model) || IsPreset(p.FallbackModel) {
			return false
		}
		names[name] = true
	}
	return len(presets) <= 50
}

// samples reports whether the preset's sampling is within what models take.
func (p ChatPreset) samples() bool {
	return (p.Temperature == nil || *p.Temperature >= 0 && *p.Temperature <= 2) && (p.TopP == nil || *p.TopP > 0 && *p.TopP <= 1)
}

// lorasValid reports whether LoRAs are as many as a run takes, each named and at a strength it takes.
func lorasValid(loras []provenance.LoRA) bool {
	return len(loras) <= 8 && !slices.ContainsFunc(loras, func(l provenance.LoRA) bool {
		return l.Name == "" || len(l.Name) > 256 || l.Strength < -16 || l.Strength > 16
	})
}

// Valid reports whether every set Appearance setting holds one of its choices.
func (a Appearance) Valid() bool {
	return choice(a.Accent) && choice(a.ColourScheme) && choice(a.Density) && choice(a.Size) && choice(a.Width) &&
		choice(a.Preset) && choice(a.Motion)
}

// choice reports whether an unset or set preference holds one of its choices.
func choice[T interface {
	comparable
	Choices() []T
}](value *T) bool {
	return value == nil || slices.Contains((*value).Choices(), *value)
}

// Preferences are the account's own settings, without the uncensored presets it has set but may
// no longer use, and Prefer Uncensored off where it can't.
func (s *Store) Preferences(ctx context.Context, account int64) (Preferences, error) {
	var raw string
	var out Preferences
	err := s.db.ReadDB.QueryRowContext(ctx, `SELECT value FROM account_preferences WHERE account_id=?`, account).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return out, nil
	}
	if err == nil {
		err = json.Unmarshal([]byte(raw), &out)
	}
	if err != nil || !slices.ContainsFunc(deref(out.ChatPresets), uncensored) && !out.prefersUncensored() {
		return out, err
	}
	a, err := s.accounts.EnabledAccount(ctx, account)
	// An account turned off keeps its settings but has no access.
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return out, err
	}
	if out.ChatPresets != nil {
		out.ChatPresets = new(ShownPresets(a, *out.ChatPresets))
	}
	if !a.Access.Features["uncensoredModels"] {
		out.PreferUncensored = nil
	}
	return out, nil
}

func uncensored(p ChatPreset) bool { return p.Uncensored }

// keepHidden is an account's new list of presets with those it can't see kept, as it was never
// shown them to send back.
func keepHidden(ctx context.Context, tx *sql.Tx, account int64, presets []ChatPreset) ([]ChatPreset, error) {
	a, err := accounts.FetchAccount(ctx, tx, account)
	if err != nil || a.Access.Features["uncensoredModels"] {
		return presets, err
	}
	if slices.ContainsFunc(presets, uncensored) {
		return nil, accounts.FeatureError("uncensoredModels")
	}
	var raw string
	err = tx.QueryRowContext(ctx, `SELECT value FROM account_preferences WHERE account_id=?`, account).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return presets, nil
	}
	if err != nil {
		return nil, err
	}
	var saved Preferences
	if err := json.Unmarshal([]byte(raw), &saved); err != nil || saved.ChatPresets == nil {
		return presets, err
	}
	kept := slices.Clone(presets)
	for _, p := range *saved.ChatPresets {
		if !p.Uncensored {
			continue
		}
		if slices.ContainsFunc(presets, p.Named) {
			return nil, ErrPresetHidden
		}
		kept = append(kept, p)
	}
	if !PresetsValid(kept) {
		return nil, ErrPreferences
	}
	return kept, nil
}

// Named reports whether another preset has this one's name, in any case.
func (p ChatPreset) Named(other ChatPreset) bool {
	return strings.EqualFold(p.Name, other.Name)
}

// AccountWork reads another account's Settings › Models overrides for an administrator.
func (s *Store) AccountWork(ctx context.Context, admin, account int64) (AccountWork, error) {
	if err := s.adminOf(ctx, admin, account); err != nil {
		return AccountWork{}, err
	}
	prefs, err := s.Preferences(ctx, account)
	if err != nil {
		return AccountWork{}, err
	}
	a, err := s.accounts.EnabledAccount(ctx, account)
	// An account turned off keeps its settings but has no access.
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return AccountWork{}, err
	}
	return AccountWork{WorkOverrides: prefs.WorkOverrides, Uncensored: a.Access.Features["uncensoredModels"]}, nil
}

// PatchAccountWork changes only another account's Settings › Models overrides, for an administrator.
func (s *Store) PatchAccountWork(ctx context.Context, admin, account int64, patch WorkOverrides) (Preferences, error) {
	if err := s.adminOf(ctx, admin, account); err != nil {
		return Preferences{}, err
	}
	return s.PatchPreferences(ctx, account, Preferences{WorkOverrides: patch})
}

// adminOf refuses an actor who isn't an administrator and an account that doesn't exist.
func (s *Store) adminOf(ctx context.Context, admin, account int64) error {
	return s.db.Read(ctx, func(tx *sql.Tx) error {
		if err := accounts.RequireAdmin(ctx, tx, admin); err != nil {
			return err
		}
		var found int
		return tx.QueryRowContext(ctx, `SELECT 1 FROM accounts WHERE id=? AND NOT deleted`, account).Scan(&found)
	})
}

func (s *Store) PatchPreferences(ctx context.Context, account int64, patch Preferences) (Preferences, error) {
	if !patch.Valid() {
		return Preferences{}, ErrPreferences
	}
	if patch.Appearance != nil && *patch.Appearance == (Appearance{}) {
		patch.Appearance = nil
	}
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		if patch.prefersUncensored() {
			a, err := accounts.FetchAccount(ctx, tx, account)
			if err != nil {
				return err
			}
			if !a.Access.Features["uncensoredModels"] {
				return accounts.FeatureError("uncensoredModels")
			}
		}
		if patch.ChatPresets != nil {
			kept, err := keepHidden(ctx, tx, account, *patch.ChatPresets)
			if err != nil {
				return err
			}
			patch.ChatPresets = &kept
		}
		raw, err := json.Marshal(patch)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO account_preferences VALUES (?1,json_patch('{}',?2))
			ON CONFLICT(account_id) DO UPDATE SET value=json_patch(value,?2)`, account, string(raw))
		return err
	})
	if err != nil {
		return Preferences{}, err
	}
	return s.Preferences(ctx, account)
}

// ResetPreferences puts the account's settings back to their defaults. What isn't a setting stays:
// the unsent chat message, when unread tracking began and what was last seen.
func (s *Store) ResetPreferences(ctx context.Context, account int64) (Preferences, error) {
	var kept Preferences
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		var raw []byte
		err := tx.QueryRowContext(ctx, `SELECT value FROM account_preferences WHERE account_id=?`, account).Scan(&raw)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		var prefs Preferences
		if err := json.Unmarshal(raw, &prefs); err != nil {
			return err
		}
		kept = Preferences{ChatDraft: prefs.ChatDraft, ChatReadFrom: prefs.ChatReadFrom,
			SeenAudio: prefs.SeenAudio, SeenImages: prefs.SeenImages, SeenVideos: prefs.SeenVideos}
		if raw, err = json.Marshal(kept); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE account_preferences SET value=? WHERE account_id=?`, string(raw), account)
		return err
	})
	return kept, err
}
