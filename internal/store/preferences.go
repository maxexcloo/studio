package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
)

// Preferences are the account's own settings; a patch changes only the fields it sets. A field
// with a tool tag is one Chat and MCP may change, described by the tag.
type Preferences struct {
	// Appearance holds the header's Appearance settings; a patch changes only the settings it sets.
	Appearance *Appearance `json:"appearance,omitempty"`
	// ChatDraft is the message being written for a new chat and ChatModel the chat model last
	// picked, so both follow the account across devices.
	ChatDraft *string `json:"chatDraft,omitempty"`
	ChatModel *string `json:"chatModel,omitempty"`
	// ChatInstructions are Settings › Models' Chat Instructions, which each new chat starts with.
	ChatInstructions *string `json:"chatInstructions,omitempty"`
	// ChatPresets are saved chat setups a new chat can start from, by name.
	ChatPresets *[]ChatPreset `json:"chatPresets,omitempty"`
	// ChatMemory is what the person asked Chat to remember across chats, one line each, which every
	// chat reads.
	ChatMemory *string `json:"chatMemory,omitempty"`
	// ChatRead is where each conversation was last viewed, by its ID, so unread chats follow the
	// account across devices; a patch changes only the conversations it names.
	ChatRead map[string]ChatRead `json:"chatRead,omitempty"`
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
	// Modifiers are the Animate menu's ticked modifier styles; UpscaleEngine and UpscaleSize are
	// the Upscale menu's engine and size ("2x" or a long side); unset takes the first engine and 4x.
	// UpscaleStrength is its strength, 0 to 1, on an engine that takes one; unset is full strength.
	Modifiers       *[]string `json:"modifiers,omitempty" tool:"Animate modifier style IDs ticked by default."`
	UpscaleEngine   *string   `json:"upscaleEngine,omitempty" tool:"Upscale menu's engine."`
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
// thinking, standing instructions, Variety, sampling and, for chats alone, outside servers.
type ChatPreset struct {
	Name         string   `json:"name"`
	Model        string   `json:"model"`
	Thinking     string   `json:"thinking,omitempty"`
	Instructions string   `json:"instructions,omitempty"`
	Variety      string   `json:"variety,omitempty"`
	Servers      []string `json:"servers,omitempty"`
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

// ChatRead is a conversation as last viewed: its update time in milliseconds and its last message.
type ChatRead struct {
	At      int64 `json:"at"`
	Message int64 `json:"message"`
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
	short := func(v string) bool { return len(v) <= 256 && strings.TrimSpace(v) == v }
	return (p.ChatInstructions == nil || len(*p.ChatInstructions) <= MaxChatInstructions) && (p.ChatMemory == nil || len(*p.ChatMemory) <= MaxChatInstructions) && (p.ChatDraft == nil || len(*p.ChatDraft) <= MaxChatDraft) && (p.ChatModel == nil || short(*p.ChatModel)) &&
		(p.ChatPresets == nil || PresetsValid(*p.ChatPresets)) &&
		(p.UpscaleEngine == nil || short(*p.UpscaleEngine)) && (p.UpscaleSize == nil || short(*p.UpscaleSize)) &&
		(p.UpscaleStrength == nil || *p.UpscaleStrength >= 0 && *p.UpscaleStrength <= 1) &&
		(p.Modifiers == nil || len(*p.Modifiers) <= 100 && !slices.ContainsFunc(*p.Modifiers, func(m string) bool { return !short(m) })) &&
		(p.EnhanceAddOns == nil || len(*p.EnhanceAddOns) <= 100 && !slices.ContainsFunc(*p.EnhanceAddOns, func(m string) bool { return !short(m) }))
}

// The Enhance add-ons that aren't Library styles: AddOnGuides follows the model's prompting guide,
// in the writer and with the guide's negative prompt; AddOnNegative has Enhance write a negative
// prompt where none was typed.
const (
	AddOnGuides   = "guides"
	AddOnNegative = "negative"
)

// EnhanceGuides is the Enhance level that isn't a Library style: it keeps a finished prompt's scene and
// adapts only its form to the model's prompting guide.
const EnhanceGuides = "guides"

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

// Shown are the presets the account may see and use.
func (a Account) Shown(presets []ChatPreset) []ChatPreset {
	return slices.DeleteFunc(slices.Clone(presets), func(p ChatPreset) bool {
		return p.Uncensored && !a.Access.Features["uncensoredModels"]
	})
}

// What a chat or preset may set, "" for the default.
var (
	Thinkings = []string{"", "off", "low", "medium", "high"}
	Varieties = []string{"", "low", "high"}
)

// PresetsValid reports whether chat presets are few, named once each and within a chat's limits.
func PresetsValid(presets []ChatPreset) bool {
	names := map[string]bool{}
	for _, p := range presets {
		name := strings.ToLower(p.Name)
		if p.Name == "" || len(p.Name) > 60 || strings.TrimSpace(p.Name) != p.Name || names[name] || len(p.Model) > 256 ||
			len(p.Instructions) > MaxChatInstructions || len(p.Servers) > 50 ||
			!slices.Contains(Thinkings, p.Thinking) || !slices.Contains(Varieties, p.Variety) || !p.samples() ||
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
func lorasValid(loras []LoRA) bool {
	return len(loras) <= 8 && !slices.ContainsFunc(loras, func(l LoRA) bool {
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

// Preferences are the account's own settings, without the uncensored presets and models it has set
// but may no longer use.
func (s *Store) Preferences(ctx context.Context, account int64) (Preferences, error) {
	var raw string
	var out Preferences
	err := s.read.QueryRowContext(ctx, `SELECT value FROM account_preferences WHERE account_id=?`, account).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return out, nil
	}
	if err == nil {
		err = json.Unmarshal([]byte(raw), &out)
	}
	if err != nil || !slices.ContainsFunc(deref(out.ChatPresets), uncensored) && !out.namesUncensored() {
		return out, err
	}
	a, err := s.EnabledAccount(ctx, account)
	// An account turned off keeps its settings but has no access.
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return out, err
	}
	if out.ChatPresets != nil {
		out.ChatPresets = new(a.Shown(*out.ChatPresets))
	}
	if !a.Access.Features["uncensoredModels"] {
		out.WorkOverrides = out.withoutUncensored()
	}
	return out, nil
}

func uncensored(p ChatPreset) bool { return p.Uncensored }

// keepHidden is an account's new list of presets with those it can't see kept, as it was never
// shown them to send back.
func keepHidden(ctx context.Context, tx *sql.Tx, account int64, presets []ChatPreset) ([]ChatPreset, error) {
	a, err := fetchAccount(ctx, tx, account)
	if err != nil || a.Access.Features["uncensoredModels"] {
		return presets, err
	}
	if slices.ContainsFunc(presets, uncensored) {
		return nil, FeatureError("uncensoredModels")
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

// AccountWork reads another account's Settings › Models overrides for an administrator, without the
// uncensored models unless both may use them.
func (s *Store) AccountWork(ctx context.Context, admin, account int64) (AccountWork, error) {
	if err := s.adminOf(ctx, admin, account); err != nil {
		return AccountWork{}, err
	}
	prefs, err := s.Preferences(ctx, account)
	if err != nil {
		return AccountWork{}, err
	}
	out := AccountWork{WorkOverrides: prefs.WorkOverrides, Uncensored: true}
	for _, id := range []int64{admin, account} {
		a, err := s.EnabledAccount(ctx, id)
		// An account turned off keeps its settings but has no access.
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return AccountWork{}, err
		}
		out.Uncensored = out.Uncensored && a.Access.Features["uncensoredModels"]
	}
	if !out.Uncensored {
		out.WorkOverrides = out.withoutUncensored()
	}
	return out, nil
}

// PatchAccountWork changes only another account's Settings › Models overrides, for an administrator.
func (s *Store) PatchAccountWork(ctx context.Context, admin, account int64, patch WorkOverrides) (Preferences, error) {
	if err := s.adminOf(ctx, admin, account); err != nil {
		return Preferences{}, err
	}
	if patch.namesUncensored() {
		a, err := s.EnabledAccount(ctx, admin)
		if err != nil {
			return Preferences{}, err
		}
		if !a.Access.Features["uncensoredModels"] {
			return Preferences{}, FeatureError("uncensoredModels")
		}
	}
	return s.PatchPreferences(ctx, account, Preferences{WorkOverrides: patch})
}

// adminOf refuses an actor who isn't an administrator and an account that doesn't exist.
func (s *Store) adminOf(ctx context.Context, admin, account int64) error {
	return s.Read(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, admin); err != nil {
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
	err := s.Write(ctx, func(tx *sql.Tx) error {
		if patch.namesUncensored() {
			a, err := fetchAccount(ctx, tx, account)
			if err != nil {
				return err
			}
			if !a.Access.Features["uncensoredModels"] {
				return FeatureError("uncensoredModels")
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
// the unsent chat message and what was last read and seen.
func (s *Store) ResetPreferences(ctx context.Context, account int64) (Preferences, error) {
	prefs, err := s.Preferences(ctx, account)
	if err != nil {
		return Preferences{}, err
	}
	kept := Preferences{ChatDraft: prefs.ChatDraft, ChatRead: prefs.ChatRead, ChatReadFrom: prefs.ChatReadFrom,
		SeenAudio: prefs.SeenAudio, SeenImages: prefs.SeenImages, SeenVideos: prefs.SeenVideos}
	raw, err := json.Marshal(kept)
	if err != nil {
		return Preferences{}, err
	}
	_, err = s.write.ExecContext(ctx, `UPDATE account_preferences SET value=? WHERE account_id=?`, string(raw), account)
	return kept, err
}

type SessionDevice struct {
	ID        string `json:"id"`
	CreatedAt int64  `json:"createdAt"`
	UsedAt    int64  `json:"usedAt"`
	UserAgent string `json:"userAgent"`
	Current   bool   `json:"current"`
}

func (s *Store) SessionDevices(ctx context.Context, account int64, current string) ([]SessionDevice, error) {
	rows, err := s.read.QueryContext(ctx, `SELECT public_id,created_at,used_at,user_agent,token_hash=? FROM sessions
		WHERE account_id=? ORDER BY created_at DESC,public_id`, current, account)
	if err != nil {
		return nil, err
	}
	return Collect(rows, func(rows *sql.Rows) (SessionDevice, error) {
		var d SessionDevice
		err := rows.Scan(&d.ID, &d.CreatedAt, &d.UsedAt, &d.UserAgent, &d.Current)
		return d, err
	})
}

func (s *Store) RevokeSessionDevice(ctx context.Context, account int64, id string) (string, error) {
	var hash string
	err := s.write.QueryRowContext(ctx, `DELETE FROM sessions WHERE account_id=? AND public_id=? RETURNING token_hash`, account, id).Scan(&hash)
	return hash, err
}

// RevokeOtherSessions ends every session of the account except the one whose token hashes to
// current, returning each ended session's public ID and token hash.
func (s *Store) RevokeOtherSessions(ctx context.Context, account int64, current string) (map[string]string, error) {
	rows, err := s.write.QueryContext(ctx, `DELETE FROM sessions WHERE account_id=? AND token_hash<>? RETURNING public_id,token_hash`, account, current)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ended := map[string]string{}
	for rows.Next() {
		var id, hash string
		if err := rows.Scan(&id, &hash); err != nil {
			return nil, err
		}
		ended[id] = hash
	}
	return ended, rows.Err()
}

type PromptRecord struct {
	ID int64 `json:"id"`
	// Field is the prompt ("prompt") or the negative prompt ("negative").
	Field  string `json:"field"`
	Prompt string `json:"prompt"`
	Model  string `json:"model"`
	// Kind is the kind of work whose Recent holds it: image, video or audio.
	Kind      string `json:"kind"`
	UpdatedAt int64  `json:"updatedAt"`
	Pinned    bool   `json:"pinned"`
	Uses      int    `json:"uses"`
}

const promptColumns = "id,field,prompt,model,kind,updated_at,pinned,uses"

func scanPrompt(row interface{ Scan(...any) error }) (PromptRecord, error) {
	var r PromptRecord
	err := row.Scan(&r.ID, &r.Field, &r.Prompt, &r.Model, &r.Kind, &r.UpdatedAt, &r.Pinned, &r.Uses)
	return r, err
}

func (s *Store) Prompts(ctx context.Context, account int64, field, kind, q string) ([]PromptRecord, error) {
	rows, err := s.read.QueryContext(ctx, `SELECT `+promptColumns+` FROM prompt_history
		WHERE account_id=? AND field=? AND kind=? AND instr(lower(prompt),lower(?))>0 ORDER BY pinned DESC,updated_at DESC,id DESC LIMIT 100`, account, field, kind, q)
	if err != nil {
		return nil, err
	}
	return Collect(rows, func(rows *sql.Rows) (PromptRecord, error) { return scanPrompt(rows) })
}

// RecordedPrompt reads the history row a submitted job's prompt left, if the account keeps one.
func (s *Store) RecordedPrompt(ctx context.Context, account int64, kind, prompt string) (PromptRecord, error) {
	return scanPrompt(s.read.QueryRowContext(ctx, `SELECT `+promptColumns+` FROM prompt_history
		WHERE account_id=? AND field='prompt' AND kind=? AND lower(trim(prompt))=lower(trim(?))`, account, kind, prompt))
}

// LikePrompt likes a prompt in a kind's Recent, recording it first if no run of that kind has used it yet.
func (s *Store) LikePrompt(ctx context.Context, account int64, field, kind, prompt string) (PromptRecord, error) {
	return scanPrompt(s.write.QueryRowContext(ctx, `INSERT INTO prompt_history(account_id,field,prompt,model,kind,updated_at,pinned)
		VALUES(?,?,trim(?),'',?,?,1) ON CONFLICT(account_id,field,kind,lower(trim(prompt))) DO UPDATE SET pinned=1
		RETURNING `+promptColumns, account, field, prompt, kind, time.Now().UnixMilli()))
}

func (s *Store) PinPrompt(ctx context.Context, account, id int64, pinned bool) (PromptRecord, error) {
	return scanPrompt(s.write.QueryRowContext(ctx, `UPDATE prompt_history SET pinned=? WHERE account_id=? AND id=?
		RETURNING `+promptColumns, pinned, account, id))
}

func (s *Store) ForgetPrompt(ctx context.Context, account, id int64) error {
	return s.write.QueryRowContext(ctx, `DELETE FROM prompt_history WHERE account_id=? AND id=? RETURNING id`, account, id).Scan(&id)
}

func (s *Store) ClearPrompts(ctx context.Context, account int64, field, kind string) error {
	_, err := s.write.ExecContext(ctx, `DELETE FROM prompt_history WHERE account_id=? AND field=? AND kind=? AND pinned=0`, account, field, kind)
	return err
}
