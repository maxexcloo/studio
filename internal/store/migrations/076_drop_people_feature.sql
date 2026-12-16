UPDATE account_groups SET features=json_remove(features,'$.people');
UPDATE accounts SET feature_off=json_remove(feature_off,'$.people');
