package library

// systemTemplates are the built-in Improve Prompt, Animate and Edit & Recreate change templates.
// Each is seeded as a Library record that can be edited and restored (seedTemplates).
var systemTemplates = []Template{
	// Improve Prompt
	{ID: "improve:tidy", Name: "Tidy", Description: "Clean up wording and merge notes without adding details", Kind: "improve",
		Instruction: `Clean up spelling, grammar, and phrasing, and format the prompt for the model's guide. Merge loose notes and corrections into one coherent request, letting later notes override earlier ones and describing each subject once. Keep every subject, detail, style, and quoted text exactly as given, and add nothing new.`},
	{ID: "improve:enhance", Name: "Enhance", Description: "Make what is already there specific and concrete", Kind: "improve",
		Instruction: `Keep the exact subject, setting, action, and style, and make what is already implied concrete and renderable: sharpen materials, light direction, physical contact, and framing. Add at most three grounded visual details that belong to the existing scene, never new subjects or unrelated twists.`},
	{ID: "improve:creative", Name: "Creative", Description: "Build a vivid, cohesive scene from a short idea", Kind: "improve",
		Instruction: `Keep the requested subject, action, and any named style, then make deliberate art-direction choices for what was left open: a fitting location with concrete details, a specific light source, a camera angle, and a cohesive palette and mood. Choose an interesting, natural take over a generic default, without adding competing subjects.`},
	{ID: "improve:fix", Name: "Fix Issues", Description: "Clarify counts, hands, placement and legible text", Kind: "improve",
		Instruction: `Resolve ambiguities that image models mishandle: exact counts, which hand holds or touches what, left-and-right placement, clear spatial separation, and clean silhouettes. Quote any text meant to appear verbatim and state where and how it is rendered. Leave the subject, style, and mood unchanged.`},

	// Animate
	{ID: "animate:living", Name: "Next Moment", Description: "Finish what is already happening and show the result", Kind: "animate",
		Instruction: `Continue the exact moment shown in the opening frame. Let the person, animal, or object naturally finish what they are already doing and show the plain, immediate result. Follow the action with steady, motivated framing and cut to a closer angle only when it shows the action or result more clearly. Keep the natural sounds of the place and action.`,
		Video:       `The moment continues naturally as the main subject finishes what they are doing and the immediate result plays out; the camera holds steady, then moves closer to follow the action and settle on the outcome, with natural ambient sound.`},
	{ID: "animate:action", Name: "Bold Action", Description: "One committed physical movement with clear follow-through", Kind: "animate",
		Instruction: `Drive the clip with one decisive, physically believable movement using what is already in reach. Show the preparation from the opening pose, the movement with real weight and momentum, and a clear settling at the end. Track the motion cleanly and cut once to a closer angle on the key moment if it clarifies the action, with grounded sounds of movement and contact.`,
		Video:       `The main subject commits to one clear, energetic physical movement using what is around them, with real weight and follow-through; a tracking camera moves with the action and settles cleanly as it finishes, with natural sounds of motion and contact.`},
	{ID: "animate:dialogue", Name: "Dialogue", Description: "One short, natural spoken exchange", Kind: "animate",
		Instruction: `If a person is in the frame, center the clip on one brief, believable spoken line—or a line and short reply—to someone in or just out of frame, grounded in what is happening here. Never speak to the camera. Cut to a closer shot or over-the-shoulder angle for the reply or reaction, with room tone underneath. If no person is present, add no one and let a natural action and its sound carry the clip.`,
		Video:       `The person in the frame speaks one brief, natural line to someone nearby while continuing what they are doing, followed by a quiet pause and reaction; the camera holds a steady medium shot before cutting closer on the response, with natural voice and room ambience.`},
	{ID: "animate:cinematic", Name: "Camera Move", Description: "One slow, motivated camera move that opens up the scene", Kind: "animate",
		Instruction: `Let one deliberate, smooth camera move carry the clip—a slow push-in on a key detail, a pull-back to show the surrounding space, a gentle arc around the subject, or a slow crane—motivated by what the opening frame hides or highlights. Keep the subject naturally alive in what they are already doing and end on a settled, purposeful framing.`,
		Video:       `The camera moves slowly and steadily—pushing in on the focal detail or pulling back to reveal the surrounding space—while the scene continues naturally at real-time speed, settling into a composed final frame with quiet ambient sound.`},
	{ID: "animate:atmosphere", Name: "Atmosphere", Description: "A natural shift in light, weather or surroundings", Kind: "animate",
		Instruction: `Let the environment shift naturally for a reason already present in the scene: a passing cloud, a lamp switching on, rising steam, a breeze moving foliage and fabric, or light shifting across surfaces. Show how the subject notices or responds naturally in one calm beat, held in steady, unhurried framing with grounded ambient sound.`,
		Video:       `Light and atmosphere shift naturally across the scene—such as passing clouds, moving air, or a nearby light source—while the subject responds calmly in place; the camera pushes in slowly and holds steady with grounded ambient sound.`},
	{ID: "animate:long-take", Name: "One Take", Description: "Keep the whole clip in one continuous shot without cuts", Kind: "animate", Modifier: true,
		Instruction: `Film the entire clip as one continuous shot with no cuts. Use a single steady frame or one smooth, motivated camera move to follow the action from start to finish.`},

	// Edit & Recreate
	{ID: "change:repair-detail", Name: "Fix Flaws", Description: "Repair a visible flaw without altering the rest", Kind: "change", Actions: []string{"edit"},
		Instruction: `Find the most noticeable rendering flaw—such as malformed hands, distorted faces, broken reflections, doubled edges, or garbled text—and describe the smallest fix that makes it look natural. Preserve identity, pose, lighting, framing, surrounding details, and any intended wording verbatim.`},
	{ID: "change:clean-up", Name: "Clean Up", Description: "Remove distracting clutter and simplify the background", Kind: "change", Actions: []string{"edit"},
		Instruction: `Remove the secondary objects or background clutter that compete with the main subject, rebuilding the covered surfaces to match the surrounding texture, perspective, and light. Keep everything that defines the location, every prop in use, and the subject, framing, and lighting untouched.`},
	{ID: "change:relight", Name: "Relight", Description: "Change the lighting, time of day or weather", Kind: "change",
		Instruction: `Shift the scene to a clearly different lighting, time of day, or weather that still belongs to this place—stating the new light source, direction, color temperature, and how it falls across faces, clothing, and surfaces. Keep the subject's identity, pose, outfit, and composition.`},
	{ID: "change:wardrobe-swap", Name: "New Outfit", Description: "Change the clothing to fit the scene differently", Kind: "change",
		Instruction: `Replace the subject's outfit with a cohesive new one that suits the setting and activity while contrasting clearly in silhouette, fabric, and color. Describe each garment concretely and fit it naturally to the current pose. Keep the face, hair, build, expression, setting, and lighting unchanged.`},
	{ID: "change:new-pose", Name: "New Pose & Expression", Description: "Change the posture, gesture or expression naturally", Kind: "change",
		Instruction: `Put the subject into a clearly different, natural pose and fitting expression that suit the scene—specifying where their weight rests, what their hands do, and where they look. Keep their identity, face, build, outfit, setting, lighting, and style.`},
	{ID: "change:new-setting", Name: "New Setting", Description: "Place the same subject somewhere new", Kind: "change", Actions: []string{"recreate"},
		Instruction: `Move the same subject and activity to a contrasting location where they still make sense. Ground the new place with two concrete architectural or environmental details and light that belongs there. Keep the subject's identity, clothing, visual style, and shot size.`},
	{ID: "change:reframe", Name: "Reframe", Description: "Try a closer, wider or different camera angle", Kind: "change", Actions: []string{"recreate"},
		Instruction: `Recompose the exact same moment from a clearly different, physically plausible camera position—closer for intimacy, wider to show more of the space, or from a contrasting angle and height. Specify the new shot size, vantage point, and depth of field while keeping the subject, outfit, action, place, and lighting.`},
	{ID: "change:new-visual-treatment", Name: "Change Style", Description: "Render the same scene in another medium or color grade", Kind: "change",
		Instruction: `Reinterpret the same scene in a clearly different visual treatment—such as realistic photography, a drawn or painted medium, or a contrasting film color grade—naming the medium's concrete texture, edges, and palette. Keep the subject, composition, setting, and action intact.`},
}
