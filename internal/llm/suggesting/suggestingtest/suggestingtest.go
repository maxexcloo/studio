// Package suggestingtest is ideas for the tests of what suggests and of those who ask it.
package suggestingtest

import "github.com/maxexcloo/studio/internal/llm/suggesting"

// Keeper are six ideas for a lighthouse keeper's picture, as a writer should
// return them.
var Keeper = []suggesting.MotionIdea{
	{Label: "Lantern Blown Out", Beats: []string{"A gust snuffs the lantern and the rocks go dark.", "The keeper crouches behind a boulder and strikes a match.", "The flame flares up and shows the tide around his boots."}, Camera: "The camera pushes in on the match"},
	{Label: "Bucket Down the Stairs", Beats: []string{"His elbow knocks a bucket from the wall.", "It clatters down the steps, spilling fish.", "Gulls dive in and strip the stairs bare."}, Camera: "The camera tilts down after the bucket."},
	{Label: "Late Relief", Beats: []string{"A woman in oilskins climbs up and says, \"You owe me a night's sleep.\"", "He hands her the lantern and says, \"Then don't drop it.\""}, Camera: "The camera arcs around them."},
	{Label: "Up the Tower", Beats: []string{"The keeper runs for the tower door.", "He takes the spiral stairs two at a time.", "He throws the shutters open on the storm."}, Camera: "The camera follows close behind him."},
	{Label: "Runaway Cap", Beats: []string{"The wind whips the cap off his head.", "He scrambles down the slope after it.", "He stamps on its brim just short of the surf."}, Camera: "The camera tracks beside his boots."},
	{Label: "Ship in the Fog", Beats: []string{"Fog swallows the rocks and the beam cuts through it.", "A tall ship looms out of it, sails torn.", "He runs for the bell and swings it hard."}, Camera: "The camera cranes up past the tower."},
}
