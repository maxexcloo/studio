-- A provider's error, a refusal or otherwise, reads as the model not replying.
UPDATE chat_conversations SET error = 'The model could not reply' || substr(error, 29)
WHERE error LIKE 'The model refused this reply' || char(10) || '%';
