# Features

Everything Studio does, organised by what you want to do. Optional capabilities are compiled-in plugins that an administrator enables in Administration › Plugins; nothing is shown for a plugin that is off. [`configuration.md`](configuration.md) lists each plugin's defaults and requirements. Features that write prompts, suggest changes or inspect images need a text or vision model in Radiance or a cloud gateway.

- [Make Something](#make-something)
- [Characters & Character Wizard](#characters--character-wizard)
- [Plan a Video](#plan-a-video)
- [Find Ideas](#find-ideas)
- [Refine a Result](#refine-a-result)
- [Decide Between Options](#decide-between-options)
- [Ask for It in Chat](#ask-for-it-in-chat)
- [Let Studio Work While You're Away](#let-studio-work-while-youre-away)
- [Browse Civitai & Reddit](#browse-civitai--reddit)
- [Organise & Share](#organise--share)
- [Use Studio From Other Apps](#use-studio-from-other-apps)
- [Run Studio for Others](#run-studio-for-others)
- [Safety](#safety)
- [How the Parts Work Together](#how-the-parts-work-together)

## Make Something

The composer sits under the gallery pages — and can also open over the viewer — for generating images, videos and audio. It shows only the controls, LoRAs and references the chosen model supports, and keeps separate drafts for Image, Video and Audio across reloads.

- **Fast & Quality:** every image and video model list is headed by speed and family (`Fast · Krea 2`, `Quality · MiniMax H3`), then `Cloud`. Pick `Fast` or `Quality` itself to run the model it names, chosen in **Administration › Models** or by Studio.
- **Draft & Quality:** new images start as a **Draft**, on your Fast model at about 1K. One press of **Quality** beside the prompt's model runs your Quality model at its full size instead. A size you choose always wins, a model you pick by name starts at its own size, and an edit keeps its picture's. Set **Image Model** in **Settings › Models** to start on something else. Chat and MCP follow the same rules. For a model that draws poorly at 1K, state the fewest pixels it needs as `min_pixels` under its `metadata` in Radiance's fleet file.
- **References:** attach gallery items or uploaded files as pictures to edit from, a video's start and end frames, source video clips, sounds or a song.
- **LoRAs:** stack LoRAs with individual strengths, automatic trigger words, and **Suggest LoRAs** to pick ones that fit your prompt. **Recipes** beside it, and beside the models, saves the model, LoRAs and settings under a name to use again and offers the combinations you like most often; **LoRAs Only** takes a recipe's LoRAs and leaves the rest. **Test…** in Library makes one image at each of a LoRA's strengths and, once you pick a winner, an administrator can **Save Default Strength** from it.
- **Audio:** generate speech using a model's built-in voices, library voices or a custom voice name with spoken delivery instructions, or cloned from reference clips and their transcripts on a model that takes them, or generate music from lyrics and a style description.
- **AI Tools:** **Enhance** rewrites a prompt before it runs, from a light tidy to a full scene, following the model's own prompting guide. A prompt Chat or an MCP client sends to a model whose guide it wasn't written for keeps its scene and is adapted to that guide as it runs, unless **Enhance** is off for that request. So is a picture's finished prompt that they run again on, or that a failure moves to, a model with another guide, and a clip's prompt loses the sections only some video models read wherever another model gets it. Other tools write a negative prompt or apply a change you describe. **Check Prompt First** lets you check or edit the rewritten prompt before generation starts, and a non-blocking strip beneath an assistant rewrite suggests compatible LoRAs and concrete prompt changes without interrupting typing or Generate.
- **Upscale:** in the composer's settings, automatically upscale each finished image.
- **Speed & GPU Sharing:** on multi-GPU Radiance fleets where a model runs on either one card or across cards, choose **Speed** (`Automatic`, `Full Speed` or `Side by Side`) per run in the composer or for queued runs in Activity. `Full Speed` gives the run all cards alone; `Side by Side` keeps it on one card so local text stays responsive. `Automatic` gives whatever you ask for `Full Speed`, however large the run, but runs your images `Side by Side` while a local text or speech model holds one card and both wouldn't fit, so they start at once without pushing it out. Dream's images always run `Side by Side`, and videos always use all cards.
- **Wildcards:** write `{red|blue|green}` in a prompt and each item takes one option, every option used before any repeats. A set seed repeats the same choices, a comparison's sides share theirs, and `\{` and `\}` keep braces as written.
- **Recent Prompts:** search earlier prompts and pin favourites to the top.

Every run shows live previews and an estimated wait. **Activity** (where a failure notification opens, on its job) lists everything running, queued or failed, each linked to the chat, comparison, project or session it came from, where you can reorder, pause, stop, change speed on queued runs or retry. Active and queued jobs running on one card beside local text are labelled **`Side by Side`**. Failed work retries automatically and then switches to the closest working model that can make it, at once when its own model can't load; a request the model refuses as invalid stops instead.

**Cloud Models** (the `cloud` plugin) appear alongside local models. When a provider refuses a job or hits a quota or billing limit, Studio automatically reruns it on a local model that can handle the task (while comparison sides keep the exact model you picked).

## Characters & Character Wizard

Save reusable people in **Settings › Characters** with their name, appearance description and up to six reference cards: **Face**, **Full Body**, **Turnaround** (front, side and back), **Three-Quarter**, **Expressions** and **Scene**. **Make All** leaves out **Three-Quarter** and **Expressions**, which models seldom get right, but each can still be made by itself. A vision model checks each picture made and says what is wrong with one that shows the person twice or has something missing or extra, with **Make Again** beside it; it stays unless you replace it. Adding a character to a composer draft fills in their appearance words and the two cards that hold them best (**Face**, then **Turnaround** or **Full Body**); **⋯** on the chosen character adds any other card.

**Dream** suggests whole characters of its own: at most one a day waits in the deck with a name, an appearance and their **Face**, **Full Body**, **Turnaround** and **Scene**, made on local models. A picture with a plain fault goes to Discards with the reason and is made again once; if that fails too the character goes without it, or isn't suggested where it is the face or body. **Like** or **Accept** saves them to Characters and teaches Taste, **Dislike** drops them, and **Edit First…** in the card's **⋯** opens them in the wizard before saving. **Characters** in **Dream › Settings** turns this off.

**Characters** in Chat's message box keeps up to four of them in that chat: every image and video it then generates starts from their appearance and takes their pictures where the model accepts references, until you take them off or ask for something without them. **New Character…** in a chat result's **⋯** saves the person shown, and **Keep in Chat** adds them to the chat. Where one person who isn't saved runs through a batch, as through a year, Chat makes the first picture and gives it to the rest as their reference, or says when the model takes none.

The **Character Wizard** guides you through creating or updating a character in three steps:

1. **Start:** pick a gallery picture, upload a photo type a short description or press **Randomise** for someone new the text model makes up.
2. **Details:** a text model drafts a name and appearance description from your starting point (or write and refine them by hand).
3. **Pictures:** upload, pick or generate missing reference cards with **Make** or **Make All**, with per-slot **Undo** if you regenerate one. **Make All** makes the face first, then the full-length cards from it, then the rest, and **Model** picks the image model for this character alone. Reference jobs keep running even if you close the sheet and come back later.

## Plan a Video

**Storyboards**, in the Videos view menu, turn an idea into a finished video one shot at a time. One button always shows what comes next:

1. **Write:** Chat's text model writes the shots from your brief and saved characters, each with its prompt, camera and length, or add and arrange them yourself.
2. **Make Stills:** makes a picture of every shot, following its characters' appearance and pictures.
3. **Review:** shows one still at a time to approve, redo or edit.
4. **Make Video:** once every still is approved, makes a clip from each, its prompt written the way the video model reads it, and joins them in order.

A video model makes only some lengths, so a shot may run a little longer than you asked: each shot and the total show the length they come out at.

Redoing or editing one shot leaves the others as they are, and moving shots only joins the clips again. A storyboard keeps its place through a reload or a restart, and Chat and MCP can do every step.

## Find Ideas

- **Suggestions:** the Animate, Edit and Recreate menus offer changes and motions tailored to the picture you are viewing, Animate's as six different kinds of small scene, paced to its **Length**. They follow the chat, Dream project or Iterate trail a picture came from: its instructions, characters, what you asked for and what you turned down. **Refresh** asks for new ideas, and **Guide…** steers them in a direction you choose.
- **Templates:** In the Animate, Edit and Recreate menus **Best Fit** follows the picture's own mood, setting and subject; **Surprise Me** takes it somewhere unexpected, apart from your latest work. Both follow your Taste, your LoRAs and the model's prompting guide. Above them are ready-made changes and motions in a few folders (story, camera, people, scenes, outfits, social looks and styles) that administrators can edit or extend in Administration › Templates. One with **Adapt to Picture** on finds its own way to do it with what each picture shows, and pressing a folder's name picks the one in it that suits the picture best (**Pick for Me**), while its arrow opens the folder.
- **Prompt Ideas:** with an empty prompt, AI Tools suggests prompts for this model from your Taste, your notes and work you liked.
- **How Ideas Are Chosen:** wherever Studio comes up with something for you (Prompt Ideas, Dream, Vary, More Like This, Animate and storyboards), the text model names about three times as many ideas as needed from your request, a changing pick of your Taste and its themes, and what your recent work overuses. Studio keeps those furthest from your recent work and from one another, leaning towards themes you like and away from those you turn down, then writes each to the model's own prompting guide and checks it against `Never`. Chat's own model writes the prompts of a batch together, each unlike the others, and checks that none repeats an earlier one of the chat and that each has your `Always` words. A clip's ideas grow out of the picture it opens on, or the clip it continues, take nothing from your other work but your Taste, and keep apart from your latest clips by what happens in them. With an embedding model ideas compare by meaning, otherwise by their words. Prompt History shows the idea, how it was chosen, what of it a clip's prompt leaves out and anything that fell back. A request that lists what it wants gets exactly that.
- **More Like This:** writes fresh variations of an item's prompt and runs them.
- **Search:** type what you remember, such as `a rainy street at night`. It matches the words in any order, and other forms of them (`rain`, `rainy`, `raining`), across titles, prompts, captions, notes, tags and the names of characters, LoRAs and models. Items with the words just as typed come first, then those with every word, then, under **Close Matches**, those with most of three or more words; the chosen sort orders each group, and every filter still applies. It needs no model, so it answers at once. Chat and MCP search the same way.
- **Similar:** finds visually and semantically similar items in your gallery, from close to loose, using either a local embedding model or a cloud gateway embedding model.
- **Moodboard:** select 3 to 10 images and pick **Moodboard** from the selection's `⋯` to see the look they share, with the model and LoRAs most of them used. Edit its new prompt and open it in the composer, find what looks like all of them together with **Similar**, or start a Dream project from its brief, styles and images with **Dream From This…**.
- **From Elsewhere:** any image or video on Civitai or Reddit can be imported, animated, used as a reference or recreated, keeping its original prompt where available.

## Refine a Result

Every item exposes the same action menus wherever it appears: gallery, viewer, Chat, Iterate, Compare and Dream.

- **Edit:** describe a change, apply a template or suggestion, or open the picture in the composer.
- **Paint Mask:** brush over the area to change while leaving the rest intact. **Select Subject** builds the mask automatically when Radiance serves a segmentation model.
- **Fix This:** say what is wrong with part of a picture, such as a hand or a sign. A vision model marks the place and writes the change that puts it right, such as the hand to redraw or the word to correct; edit either, then **Fix** repairs only that part as a new version, blending its edge where the model can. The version is marked **Fix This** with what you named. Chat and MCP can do the same, and Chat shows the place for you to allow first.
- **Animate & Extend:** turn an image into a video, or extend a clip from its last frame using a template, a suggestion or your own words. Animating an image likes it. **Modifiers** such as **Dialogue**, **Music**, **Handheld** or **Quick Cuts** go with any of them, where the video model can do it. What you leave open (what happens, the camera, any talk) differs from clip to clip. Where the model makes sound, people speak when the moment gives them a reason to, someone on their own included, and otherwise nobody does; **Dialogue** and **No Talking** settle it. Clips run 8 seconds where the model can, unless you choose a **Length**. A length longer than the model makes in one go is made in parts, each continuing the last, and joined.
- **Video Tools & Clip Editing:** transform any clip with **Back & Forth**, **Reverse**, **Slow Motion**, **Smooth Motion** or **Save Frame as Image**. When a video model accepts clip inputs, you can also edit a clip in plain words or with change templates.
- **Recreate:** rerun on the same or another model (optionally keeping the seed), or ask the assistant to write a prompt from the picture itself.
- **Prompt History:** an item's Details list the path its prompt took: where it began, the idea it was written from and how that was chosen, each change with the model that made it (enhanced, adapted to another model's guide, a guide followed, trigger words added, changed by hand) and what was sent to which model, naming both when one took over from another. Failed jobs, Iterate steps and Chat's results show it too, and Chat and MCP can read it.
- **Upscale:** pick an upscaler model and factor, then inspect before and after under a split divider.
- **Report:** flag faults such as hands or text so Studio can rerun with a targeted fix, or use **Inspect Image** to have a vision model check what went wrong.

**Iterate** is built for multi-step refinement of a single picture. Describe each change and Studio rewrites the prompt and renders the next step. **Vary** tries several takes on a change at once, and **Continue From Here** branches from any earlier step without disturbing the original session. Each session has its own URL and can be searched, renamed and pinned.

The viewer's **Details** panel shows an item's full version family from original through every derived step, along with what changed at each stage.

## Decide Between Options

- **Compare:** run one prompt across multiple LoRA strengths, models, prompts, resolutions or seeds, or several prompts against several models in one matrix. **Scout First** makes two images on each model, then waits: keep the models worth more, drop the rest and **Run Remaining**. Mix LoRAs and compare against none at all, view results in a grid or under a split divider, open one to swipe between them full screen at the same zoom, and pick a winner (which likes it so Taste learns from your choice). You can also select existing gallery items and compare them directly.
- **Review:** deals your gallery's unrated results one card at a time so you can quickly like, dislike or skip, with filter chips and a `⋯` menu offering **Mark Older Viewed** (older than the current card, 1 day, 7 days or 30 days) and **Mark All Viewed** to clear unviewed backlogs. **Review Run** and **Review Chat**, in the menus of results, replies and chats, deal just that run or chat, and **Review These**, in the gallery's view menu, what a collection, saved view, search or set of filters lists; **Mark Rest Viewed** there clears what is left once you have kept your favourites, **Undo** brings it back, and Back returns to where you were. Sort by **Best First** to start with what looks most like your likes and least like your dislikes, with an occasional wildcard; nothing is hidden. It appears once an embedding model is set and you have liked and disliked at least ten items each.
- **Differences:** toggle in the gallery's View menu to show a short label on each tile describing what sets it apart from the rest of its run.

## Ask for It in Chat

Chat connects a text model to Studio's tools so it can write prompts, generate, edit, animate and upscale media, inspect results (including Civitai and Reddit images and video previews), install Civitai LoRAs into Library, search your gallery, run comparisons, rate items and organise collections. Results appear inline with the full set of item actions.

- **Attachments:** drop in gallery items, uploaded images, PDFs and text files (as supported by the chosen model).
- **Batches:** each picture of a batch starts as soon as its prompt is written, and all of them are one run. Stopping or steering the reply keeps what has queued and starts nothing more.
- **Thinking:** choose how hard a reasoning model thinks in the model picker, from the levels it has, up to Max. A chat on a cloud model starts at Low; more thinking takes longer. A model that turns a level down is asked at the nearest it has.
- **Plans & Questions:** multi-step requests display their plan as steps finish, and Chat can ask structured questions with clickable options.
- **Tool Calls:** inspect what each tool call ran, edit its arguments or open it in the composer to run again.
- **Steer:** send a message while a reply is streaming to redirect it immediately or queue it for the next turn.
- **Versions & Forking:** edit a message or regenerate a reply (even on a different model) while keeping both versions, or fork a chat to explore another branch.
- **Default Models:** **Settings › Models** holds your Image, Edit, Video, Text and Upscale models, and an unset one follows Studio's in **Administration › Models**, which has one model for each role: Image Fast, Image Quality, Video Fast, Video Quality, Text, Background Text, Vision, Embedding and Mask. Your own choice always goes before Studio's, and a chat, tool call or run stays on the model chosen for it. The text model, which can be a preset, starts new chats and writes your prompts.
- **Prefer Uncensored:** accounts allowed uncensored models can turn this on in **Settings › Models**, so a default model gives way to its **Uncensored Version**, which an administrator names on the model in Library. The standard one runs where that can't.
- **Memory & Instructions:** Chat remembers preferences you ask it to keep across conversations. Each chat can also carry standing instructions, a variety level and its own **Enhance** settings. Its level starts at Off, as Chat already writes its prompts; with one on, each batch is rewritten together before it runs. With **Follow Guides** off, its prompts are written without any model's prompting guide; until you choose, that follows Settings › Account. **Save as Preset…** in its settings keeps its model, thinking, instructions, variety, Enhance settings and MCP servers under a name. Editing a preset in Settings › Chat can add a temperature, a top P and a fallback model, which takes over with the same settings when the model fails or refuses. A preset lists beside its model wherever a text model is picked, so it can also write for Studio: prompts, suggestions, titles and Dream's ideas. Administrators can offer a preset to everyone and manage those in Administration › Chat; a preset marked uncensored shows only to accounts allowed uncensored models.
- **Projects:** attach a chat to a Dream project so its replies follow that project's brief.
- **Outside MCP Tools:** with the `mcp` plugin enabled, add external Streamable HTTP MCP servers in **Settings › Chat**, choose which tools each server exposes, tick defaults for new chats, and (as an administrator) offer shared servers to everyone. Chat asks for your approval before calling any outside tool that may modify data unless you always allow that tool.

Chats can be searched, pinned, renamed and exported as Markdown. **Share** in a chat's menu creates a read-only public snapshot — title, messages so far, and attached or generated media — leaving out your account name, file names, reasoning, tool calls and alternate versions. New messages are added only when you choose **Update Link**, and **Revoke Link** takes the page down. Chat never exposes tools that delete work for good.

## Let Studio Work While You're Away

**Dream** generates images and videos while Radiance is idle and deals them as a deck of cards (filterable by kind, source, model **Family** and project). **Accept** keeps a card neutrally, **Like** keeps it and teaches Taste, and **Dislike** moves it to **Discards** (with an optional reason), which also lists what Dream set aside itself and why, each still there to accept, with the gallery's search and filters. **Steer Dream Toward This** nudges upcoming ideas toward a card, and every card explains why Dream made it. Open a character's picture, or a comparison's **Full Screen**, to swipe through the rest without judging the card.

- **What It Makes:** new ideas and first videos of your images, comparisons to choose between, a new character to keep, and **Long Videos** (`Off`, `Sometimes` or `Often` in Dream › Settings when a video model supports long clips). What you like shows Dream which way to go: it never makes the same image or video again from a like. It uses each image once, starting with those you liked, then those you accepted or collected, then what you made and kept or starred from outside Studio. An image, its edits, variations and upscales, and whatever it came from count as one, and get one video. Some videos start from your recent chats and follow what you asked for and said next. Only what you ask for goes over something again: **Draft Videos First** animates images on a quick model and remakes the videos you like on a fuller one, and **Extend Videos To** continues the ones you keep. While its text model can't write an idea, Dream makes nothing in its place and tries again.
- **Morning Picks:** the first time you open Studio after Upkeep's and Dream's hours, a line at the top of Dream opens up to ten of its best new results, without near-duplicates, with which models used time without earning a like. **Like** and **Dislike** rate a pick as in the deck; its `⋯` holds **Steer Dream Toward This**, which keeps it and steers Dream toward it, and **Steer Dream Away From This**, which discards it and steers away for two weeks. Pressing a pick deals it in the deck. Opening it rates nothing, and nothing shows when Dream made nothing new.
- **Projects:** give Dream a brief with preferred styles, avoidances, LoRAs and limits, a **Cast** of saved characters to keep the same people from idea to idea (models that take references also get the characters' pictures), plus reference sources (pictures, Civitai/Reddit posts, LoRAs or models) that Dream explores on its own. A new project needs one sentence, which Studio names, and can start from pictures or a chat, whose brief it writes. **Delete** offers **Undo**, and the **Deleted** status filter brings a project back later.
- **Near-Twins:** automatically routes near-duplicate new ideas straight to Discards (where you can still accept them) once your comparisons calibrate similarity. Requires an embedding model.
- **Suggestions:** **Dream › Suggestions** holds all that waits for you: new projects, each started in one press, changes to the projects you have, tidy-ups to Taste's lists and words to avoid everywhere. Each is backed by evidence, for you to accept, edit or decline.
- **Kept Results:** optionally upscale kept images (`Off` unless you choose `Automatic`, `2×` or `4×`; a character's pictures stay as made) and extend kept videos to a target length (`Off`, `Automatic`, `20 s`, `30 s`) while Studio is idle.
- **Your Limits:** **Dream › Settings** holds your daily image and video limits (`Off` makes none of that kind), how many unseen cards Dream pauses at (administrators can choose `Never`), the share of images made as `Comparisons`, with new ideas for the rest, and exploration level (`Familiar`, `Balanced`, `Exploratory`). While more than 40 videos wait unseen, Dream makes fewer and lends the rest of their daily limit to images. Interactive work always takes priority over Dream, and Dream stops using cloud models once usage reaches `stops-cloud-at`.

**Taste** learns from what you rate, create, request, save and hide. **Dream › Taste** leads with your global **`Always`** rules (words every written prompt must include) and **`Never`** rules (words or traits excluded everywhere, including MCP client instructions), your likes, dislikes and notes, then what Studio learnt in two lists, **Leans Towards** and **Leans Away From**, each entry saying where it came from (your ratings, your requests or your verdicts in Dream). With an embedding model set, Studio groups what you like and dislike by what the captions show and names each group as a **Theme**, such as a place or a kind of light, which takes the place of single words; without one, or while it doesn't answer, the list says so and Studio goes by words. A theme you add to a list becomes your own words. You can correct, refresh or reset it and choose which areas it guides (Chat, Dream, prompt writing or suggestions). In an area you turn off only `Always` and `Never` hold, and Chat reads the rest only when you ask. Edits and recreations follow only `Always`, `Never` and your dislikes, so what you like never replaces their subject; variations and **More Like This** keep the prompt's subject and lean to your taste in what they change. Taste also flags when recent output starts repeating itself, and suggests tidy-ups to its own lists in **Dream › Suggestions**, to accept, edit or decline, with **Undo**.

**Notifications** (the `push` plugin) send Web Push alerts to desktop browsers and installed phones when a chat reply finishes, a run completes or fails, or Dream pauses or hits its limit. Signing a device out, from it or from another, ends its notifications.

## Browse Civitai & Reddit

Open Civitai or Reddit directly from the Studio header menu (or swipe horizontally between them on touch screens); going back returns to where you left off.

- **Civitai:** browse Models, Images and Videos with search, sorts, ratings, video lengths, prompted-only filters, comments and full generation parameters. LoRA tiles and model versions display **`Works Here`** or **`Won't Run Here`** based on the base models your Studio serves, and the Base Model filter lists your Studio's own base models first alongside **`Installed`** and **`Hide Imported`** filters. Install LoRAs straight into Library, import one or all example images and videos, jump to community media made with a model, and sync your personal Civitai collections by adding your API key in Settings › Connections.
- **Reddit:** browse subreddits, users, search results, posts and comments via Redlib without a Reddit account. Group subreddits into feeds, collect posts, and hide creators or subreddits.
- **Review Swipe Deck:** switch Civitai Images/Videos or Reddit Media into **Review** to triage items one card at a time with like, dislike, skip, undo and Details.
- **Import, Projects & Taste:** import single items, selections or whole posts while preserving Automatic1111 and ComfyUI prompts and settings for recreation; **Clone** makes a Civitai image or video again in one go, showing which of your models and LoRAs stand in, installing the LoRAs you lack and queueing the run once they land, with one of your characters in it if you like; send any picture, post, LoRA or model straight to a Dream project; likes teach Taste and can inspire Dream project suggestions (`Learn From Civitai` / `Learn From Reddit`).

## Organise & Share

- **Finding Things:** search prompts, titles and notes; filter by model, **Family**, LoRA, tag, rating, size, date and more; switch between built-in **Imported** (keeping imported media separate from generated items) and **Disliked** views; let a vision model caption and tag items in the background; save any filter combination as a view.
- **Grouping:** fold the gallery by run, chat or comparison (fanning out in place like a deck of cards), or gather items into collections, which each page counts by its own kind.
- **Bringing Things In:** upload files or whole folders, paste from the clipboard, import from a URL, or share into Studio from another app where supported.
- **Taking Things Out:** create public links for items or chats (the `shares` plugin), all listed with **Revoke** in Settings › Account, download a video or GIF, download a selection as a ZIP, or export your full non-disliked gallery from Settings › Account.
- **Mobile & Keyboard:** install Studio to your home screen for a touch-first experience. On desktop, press `?` to view keyboard shortcuts.

## Use Studio From Other Apps

With the `mcp` plugin enabled, Studio exposes a Streamable HTTP MCP server at `/mcp`. Claude Desktop, LibreChat, Open WebUI or any MCP client can do almost everything available in the web UI under your account's permissions: generate and edit media, search the gallery, run comparisons, browse, manage projects and Taste, and (for administrators) administer the server. Credentials, keys and in-person confirmations stay in Studio.

Media, exports and uploads return signed links that open without signing in. Tools that delete data for good (`delete_media`, `delete_character`, `reset_taste`) are marked destructive so clients prompt for confirmation first. See [`setup.md`](setup.md#use-from-other-apps) to connect a client.

## Run Studio for Others

Studio runs in single-user mode with no sign-in, with local usernames and passwords, or with OIDC single sign-on.

- **Guided Setup Wizard:** a new Studio opens **Set Up Studio** for its first administrator to verify sign-in, test and save Radiance's address, pick default models, toggle plugins and run a first image. Reopen it any time from Administration › Upkeep › Set Up Studio.
- **Users & Groups:** manage accounts and define per-group access to models and features. Deleting a user erases their gallery, files, prompts, chats, Taste, keys and settings for good.
- **Library & Files:** organise models, LoRAs, templates and prompting guides in collapsible type and family groups. Filter models by **Speed**, set one's own, and turn a model, or every `Fast` or `Quality` one, on or off. A model's editor names its **Uncensored Version** and turns **Use in Dream** on or off, which the selection's menu does for several. A template's editor holds what it is made for (its aspect ratio, whether anyone speaks, what it needs in the picture and which others it rules out), a prompting guide's its model's **Prompt Format** and whether it cuts within a clip, and a cloud model's what it takes, so your own records can do all that the built-in ones do. With `studio-agent`, search and download models from Hugging Face and LoRAs from Hugging Face, Civitai, URLs or uploads; run **Fill Details** to inspect a LoRA and suggest its name, family, trigger words and tags; run daily Civitai update checks; merge duplicates; restore previous record versions; and manage model files and Radiance's fleet file directly with header-aware GGUF and safetensors memory sizing.
- **Models in Memory & GPU Use:** load, park, pin and unload Radiance models in Administration › Models, and set Studio's default **GPU Use** (`Automatic`, `Side by Side` or `Full Speed`) in Administration › Generation or at the top of Activity.
- **Connections, Radiance, Workers, Usage & Performance:** verify upstream health and cloud credits in **Connections**; open **Radiance** for live fleet overview, per-card VRAM bars, `/history` sparkline gauges (busy, power, temperature, memory, fan and clock over 5 min, 15 min or 1 hr windows), loaded model telemetry and a **Dashboard** button to Radiance's built-in dashboard proxied through `/admin/radiance/` (also linked from **Connections**); inspect active, queued and failed work plus per-card VRAM bars in **Workers**, whose **Pause Dream** (also at the top of Activity) and **Pause Generations** hold Dream's or all new work for every account at once while running work finishes; track **Usage** by model and origin; view local timings (including **First Answer** alongside **First Token** for reasoning models, and for text jobs the share that needed a **Second Try** and what each model was **Chosen As**), Radiance fleet timings and optional **Bifrost** cloud gateway speeds and costs in **Performance**, with collapsible sections and tables throughout.
- **Quality & Benchmarks:** vision-scored Dream quality insights in **Quality**, plus Smoke Test and MediaBench for image and video models, and BetterBench, microBenchmark and QualityBench for text models (where installed or running as sidecars), one at a time or with **Run All**. Open any benchmark result's **Details** modal to inspect its summary and raw payload or **Export JSON**.
- **Upkeep:** schedule and toggle background captions, titles, embeddings, Dream reviews and proposals, each with what waits, when it last ran and when it runs next; in its hours Upkeep goes before Dream, and **Catch Up** runs what's left at once. Administration › Dream sets **Dream's Hours**, with about how many images and videos fit in them. Also archive unrated items, tidy orphaned metadata, download effective settings with **Export Settings** (without secrets), manage standalone binary **Updates** and restart Studio cleanly.

## Safety

Studio refuses a job only when its words hold both a plainly sexual term and someone plainly under 18: a stated age, or a word that means a child or teenager. Neither alone is ever refused, whatever the model or LoRA. It reads the job's prompt as sent (and an audio job's instructions), the prompt and caption of the pictures or clips it is made straight from and, for Chat and MCP, the message that asked for it, when the job is queued and again as it starts. A refusal is final: nothing retries it, switches its model or rewrites it. A chat message that is refused itself reaches no model. The words are in [a file a server can add to](setup.md#words-studio-refuses).

## How the Parts Work Together

| From                       | You Can Go To                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------- |
| Any gallery picture        | The composer, Iterate, Chat (Chat About This), a comparison, a collection, a Dream project        |
| An Iterate step            | A new branch, a video, and everything any picture offers                                          |
| A comparison               | The composer to change its setup, Iterate from any side, or the same comparison again             |
| A chat                     | Its results in the gallery, the Dream project it follows, a tool call opened in the composer      |
| A character                | The composer, or a new chat that keeps them                                                       |
| A Dream card               | The same Animate, Edit, Recreate and Upscale menus, Chat, or more in its direction                |
| A Dream project            | Its chats, its results in the gallery and its cards in Dream                                      |
| A Civitai or Reddit find   | The gallery, the composer, Library (LoRAs) or a Dream project                                     |
| A LoRA or model in Library | The composer, a comparison of the LoRA's strengths, what it made in the gallery                   |
| An item's Details          | The chat, comparison, session, project, post or page it came from, and every version made from it |

Ratings stay in sync across every screen. A like in Chat, a comparison winner and a card kept in Dream all appear in the gallery and guide what Taste, Dream and suggestions offer next.
