package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/h3"
)

var (
	ErrCharacterName    = errors.New("another character has this name")
	ErrCharacterPicture = errors.New("choose your own images as a character's pictures")
)

// Character is a person kept the same across runs: picking one adds its pictures as references
// and starts the prompt with its appearance.
type Character struct {
	ID         int64  `json:"id"`
	Name       string `json:"name"`
	Appearance string `json:"appearance"`
	// The pictures by role, 0 where none or once deleted.
	Face  int64 `json:"face,omitempty"`
	Body  int64 `json:"body,omitempty"`
	Scene int64 `json:"scene,omitempty"`
	// A three-quarter view, a sheet of expressions, and one of the front, side and back.
	Angle       int64 `json:"angle,omitempty"`
	Expressions int64 `json:"expressions,omitempty"`
	Turnaround  int64 `json:"turnaround,omitempty"`
}

// Picture is the place of a role's picture, or nil for an unknown role.
func (c *Character) Picture(role string) *int64 {
	return map[string]*int64{"face": &c.Face, "body": &c.Body, "scene": &c.Scene, "angle": &c.Angle, "expressions": &c.Expressions, "turnaround": &c.Turnaround}[role]
}

func present(ids ...int64) []int64 {
	return slices.DeleteFunc(ids, func(id int64) bool { return id == 0 })
}

// References are the two pictures that hold a person best, as picking the character attaches them.
// The scene and expressions join only when asked for: they bring a street or a grid with them.
func (c Character) References() []int64 {
	ids := present(c.Face, c.Turnaround, c.Body, c.Angle)
	return ids[:min(len(ids), 2)]
}

// CharacterReferences are the characters' References with each one's best picture first, so a model
// that takes few still sees everyone.
func CharacterReferences(characters []Character) []int64 {
	var ids []int64
	for place := range 2 {
		for _, c := range characters {
			if refs := c.References(); place < len(refs) && !slices.Contains(ids, refs[place]) {
				ids = append(ids, refs[place])
			}
		}
	}
	return ids
}

// Prompt starts the prompt with the character's appearance, once: in an H3 prompt, its description.
func (c Character) Prompt(prompt string) string {
	appearance := strings.TrimSpace(c.Appearance)
	if appearance == "" || strings.HasPrefix(prompt, appearance) || strings.Contains("\n\n"+prompt+"\n\n", "\n\n"+appearance+"\n\n") {
		return prompt
	}
	if led, ok := h3.Lead(prompt, appearance); ok {
		return led
	}
	return strings.TrimSpace(appearance + "\n\n" + prompt)
}

// A picture in the trash reads as none.
const characterColumns = `c.id,c.name,c.appearance,
	coalesce((SELECT id FROM media WHERE id=c.face AND deleted_at IS NULL),0),
	coalesce((SELECT id FROM media WHERE id=c.body AND deleted_at IS NULL),0),
	coalesce((SELECT id FROM media WHERE id=c.scene AND deleted_at IS NULL),0),
	coalesce((SELECT id FROM media WHERE id=c.angle AND deleted_at IS NULL),0),
	coalesce((SELECT id FROM media WHERE id=c.expressions AND deleted_at IS NULL),0),
	coalesce((SELECT id FROM media WHERE id=c.turnaround AND deleted_at IS NULL),0)`

func scanCharacter(row interface{ Scan(...any) error }) (Character, error) {
	var c Character
	err := row.Scan(&c.ID, &c.Name, &c.Appearance, &c.Face, &c.Body, &c.Scene, &c.Angle, &c.Expressions, &c.Turnaround)
	return c, err
}

func (s *Store) Characters(ctx context.Context, account int64) ([]Character, error) {
	rows, err := s.read.QueryContext(ctx, "SELECT "+characterColumns+" FROM characters c WHERE account_id=? ORDER BY name,id", account)
	if err != nil {
		return nil, err
	}
	return Collect(rows, func(rows *sql.Rows) (Character, error) { return scanCharacter(rows) })
}

// CharactersByID are the account's characters among ids, by name; a deleted one is left out.
func CharactersByID(ctx context.Context, tx *sql.Tx, account int64, ids []int64) ([]Character, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	wanted, _ := json.Marshal(ids)
	rows, err := tx.QueryContext(ctx, "SELECT "+characterColumns+` FROM characters c WHERE account_id=?
		AND id IN (SELECT value FROM json_each(?)) ORDER BY name,id`, account, string(wanted))
	if err != nil {
		return nil, err
	}
	return Collect(rows, func(rows *sql.Rows) (Character, error) { return scanCharacter(rows) })
}

// CharacterNamed finds one of the account's characters by its name, in any case.
func (s *Store) CharacterNamed(ctx context.Context, account int64, name string) (Character, error) {
	return scanCharacter(s.read.QueryRowContext(ctx, "SELECT "+characterColumns+" FROM characters c WHERE account_id=? AND name=?", account, strings.TrimSpace(name)))
}

// SaveCharacter adds the character, or changes the account's one of its ID.
func (s *Store) SaveCharacter(ctx context.Context, account int64, c Character) (saved Character, err error) {
	err = s.Write(ctx, func(tx *sql.Tx) error {
		saved, err = PutCharacter(ctx, tx, account, c)
		return err
	})
	return saved, err
}

// PutCharacter is SaveCharacter within tx.
func PutCharacter(ctx context.Context, tx *sql.Tx, account int64, c Character) (saved Character, err error) {
	var taken bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM characters WHERE account_id=? AND name=? AND id<>?)", account, c.Name, c.ID).Scan(&taken); err != nil {
		return saved, err
	}
	if taken {
		return saved, ErrCharacterName
	}
	pictures := present(c.Face, c.Body, c.Scene, c.Angle, c.Expressions, c.Turnaround)
	if len(pictures) > 0 {
		var mine int
		query := "SELECT count(*) FROM media WHERE account_id=? AND kind='image' AND deleted_at IS NULL AND id IN (?" + strings.Repeat(",?", len(pictures)-1) + ")"
		args, unique := []any{account}, map[int64]bool{}
		for _, id := range pictures {
			args, unique[id] = append(args, id), true
		}
		if err := tx.QueryRowContext(ctx, query, args...).Scan(&mine); err != nil {
			return saved, err
		}
		if mine != len(unique) {
			return saved, ErrCharacterPicture
		}
	}
	picture := func(id int64) any {
		if id == 0 {
			return nil
		}
		return id
	}
	if c.ID == 0 {
		err = tx.QueryRowContext(ctx, "INSERT INTO characters(account_id,name,appearance,face,body,scene,angle,expressions,turnaround) VALUES (?,?,?,?,?,?,?,?,?) RETURNING id",
			account, c.Name, c.Appearance, picture(c.Face), picture(c.Body), picture(c.Scene), picture(c.Angle), picture(c.Expressions), picture(c.Turnaround)).Scan(&c.ID)
	} else {
		err = tx.QueryRowContext(ctx, "UPDATE characters SET name=?,appearance=?,face=?,body=?,scene=?,angle=?,expressions=?,turnaround=? WHERE account_id=? AND id=? RETURNING id",
			c.Name, c.Appearance, picture(c.Face), picture(c.Body), picture(c.Scene), picture(c.Angle), picture(c.Expressions), picture(c.Turnaround), account, c.ID).Scan(&c.ID)
	}
	if err != nil {
		return saved, err
	}
	return scanCharacter(tx.QueryRowContext(ctx, "SELECT "+characterColumns+" FROM characters c WHERE id=?", c.ID))
}

func (s *Store) DeleteCharacter(ctx context.Context, account, id int64) error {
	return s.write.QueryRowContext(ctx, "DELETE FROM characters WHERE account_id=? AND id=? RETURNING id", account, id).Scan(&id)
}
