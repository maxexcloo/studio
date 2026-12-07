package chat

import (
	"context"
	"errors"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
	"go.mongodb.org/mongo-driver/v2/x/mongo/driver/connstring"
)

// mongoLibreChat reads LibreChat's MongoDB database: its users, conversations and messages.
type mongoLibreChat struct {
	db *mongo.Database
}

// openLibreChat connects to the database a MongoDB URL names, such as LibreChat's own MONGO_URI.
func openLibreChat(url string) (*mongoLibreChat, error) {
	parsed, err := connstring.ParseAndValidate(url)
	if err != nil {
		return nil, err
	}
	if parsed.Database == "" {
		return nil, errors.New("the LibreChat MongoDB URL must name its database")
	}
	client, err := mongo.Connect(options.Client().ApplyURI(url))
	if err != nil {
		return nil, err
	}
	return &mongoLibreChat{client.Database(parsed.Database)}, nil
}

func (m *mongoLibreChat) conversations(ctx context.Context, subjects []string, since time.Time) ([]libreChatConversation, error) {
	var users []struct {
		ID      bson.ObjectID `bson:"_id"`
		Subject string        `bson:"openidId"`
	}
	if err := m.find(ctx, "users", bson.D{{Key: "openidId", Value: bson.D{{Key: "$in", Value: subjects}}}}, &users); err != nil {
		return nil, err
	}
	// LibreChat keeps a conversation's and a message's user as the user's ID in hex.
	owners, ids := map[string]string{}, []string{}
	for _, u := range users {
		owners[u.ID.Hex()] = u.Subject
		ids = append(ids, u.ID.Hex())
	}
	if len(ids) == 0 {
		return nil, nil
	}
	var found []struct {
		ID        string    `bson:"conversationId"`
		User      string    `bson:"user"`
		Title     string    `bson:"title"`
		Model     string    `bson:"model"`
		UpdatedAt time.Time `bson:"updatedAt"`
	}
	if err := m.find(ctx, "conversations", bson.D{{Key: "user", Value: bson.D{{Key: "$in", Value: ids}}},
		{Key: "updatedAt", Value: bson.D{{Key: "$gte", Value: since}}}}, &found); err != nil {
		return nil, err
	}
	out := make([]libreChatConversation, len(found))
	index, conversations := map[string]int{}, make([]string, len(found))
	for i, c := range found {
		out[i] = libreChatConversation{ID: c.ID, Subject: owners[c.User], Title: c.Title, Model: c.Model, UpdatedAt: c.UpdatedAt}
		index[c.ID], conversations[i] = i, c.ID
	}
	if len(found) == 0 {
		return out, nil
	}
	var messages []struct {
		Conversation     string `bson:"conversationId"`
		libreChatMessage `bson:",inline"`
	}
	err := m.find(ctx, "messages", bson.D{{Key: "conversationId", Value: bson.D{{Key: "$in", Value: conversations}}},
		{Key: "user", Value: bson.D{{Key: "$in", Value: ids}}}}, &messages, options.Find().SetSort(bson.D{{Key: "createdAt", Value: 1}}))
	if err != nil {
		return nil, err
	}
	for _, message := range messages {
		i := index[message.Conversation]
		out[i].Messages = append(out[i].Messages, message.libreChatMessage)
	}
	return out, nil
}

func (m *mongoLibreChat) find(ctx context.Context, collection string, filter bson.D, into any, opts ...options.Lister[options.FindOptions]) error {
	cursor, err := m.db.Collection(collection).Find(ctx, filter, opts...)
	if err != nil {
		return err
	}
	return cursor.All(ctx, into)
}
