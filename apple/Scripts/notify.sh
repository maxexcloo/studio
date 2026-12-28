#!/bin/sh
# Sends a simulator the notification Studio would for a finished item: notify.sh <simulator> <item ID>
printf '{"aps":{"alert":{"title":"Generation Finished","body":"Your generation is ready in Studio."},"sound":"default"},"url":"/images/%s"}' "$2" |
	xcrun simctl push "$1" com.excloo.studio -
