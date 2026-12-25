# Features

What Studio does, by what you want to do. Some parts are plugins an administrator turns on in Administration › Plugins, and nothing shows for one that is off; [`configuration.md`](configuration.md) says what each needs. Features that write or suggest need a text model, in Radiance or a cloud gateway.

- [Make Something](#make-something)
- [Find Ideas](#find-ideas)
- [Refine a Result](#refine-a-result)
- [Decide Between Options](#decide-between-options)
- [Ask for It in Chat](#ask-for-it-in-chat)
- [Let Studio Work While You're Away](#let-studio-work-while-youre-away)
- [Browse Civitai & Reddit](#browse-civitai--reddit)
- [Organise & Share](#organise--share)
- [Use Studio From Other Apps](#use-studio-from-other-apps)
- [Run Studio for Others](#run-studio-for-others)
- [How the Parts Work Together](#how-the-parts-work-together)

## Make Something

The composer sits under the gallery pages and makes images, videos and audio. It offers only what the chosen model takes.

- **References:** gallery items or uploads as pictures to edit from, a video's start and end frames, clips, sounds or a song.
- **LoRAs:** a stack with strengths, trigger words added for you, and Suggest LoRAs to pick ones that suit the prompt.
- **Audio:** speech in a chosen voice with directions for how it is spoken, or music from lyrics and a style.
- **AI Tools:** Enhance rewrites a prompt before it runs, from a light tidy to a full scene, following the model's own prompting guide. Other tools write a negative prompt or apply a change you describe. Review Prompt First shows what was written before anything runs.
- **Upscale:** in Settings, upscales each image as it finishes.
- **Recent:** earlier prompts, searchable, with the ones you pin kept at the top.
- **Characters:** a person saved in Settings › Characters with their appearance and face, full-body and scene pictures. Adding one to a draft fills in both the words and the references.

A run shows a live preview and an estimate of the wait. Activity lists everything running, waiting or failed, where work can be reordered, paused, stopped or retried. Failed work retries by itself, then moves to the closest working model.

**Cloud models** (the Cloud plugin) appear beside the local ones. When the provider refuses a job or runs out of credit, Studio makes it on a local model that can take its place, though a comparison keeps the model you chose.

## Find Ideas

- **Suggestions:** the Animate, Edit and Recreate menus hold changes and motions written for the picture you are looking at. Refresh asks for different ones, and Guide… tells Studio which way to lean.
- **Templates:** ready-made changes and motions, such as lighting, film looks, camera moves and poses. Administrators can edit them and add their own.
- **Prompt Ideas:** with an empty prompt, AI Tools offers prompts drawn from what you like (with Taste).
- **More Like This:** writes new variations of an item's prompt and runs them.
- **Similar:** finds gallery items that look like one, from close to loose.
- **From Elsewhere:** any picture on Civitai or Reddit can be imported, animated, used as a reference or recreated, and its prompt reused where it has one.

## Refine a Result

An item offers the same actions wherever it appears: the gallery, the viewer, Chat, Iterate, comparisons and Dream.

- **Edit:** describe a change, pick a template or suggestion, or open the picture in the composer.
- **Paint Mask:** brush over the part to change and leave the rest alone. Select Subject makes the mask for you when Radiance has a model for it.
- **Animate & Extend:** turn a picture into a video, or continue a clip from its last frame, with a motion from the templates, a suggestion or your own words.
- **Video Tools:** reverse a clip, loop it back and forth, slow it down, smooth its motion or save a frame as an image. A video model that takes clips can also edit one in words.
- **Recreate:** run it again, on the same or another model and with the same seed if you like, or have the assistant write a prompt from the picture itself.
- **Upscale:** choose a model and size, then compare the result with the original under one divider.
- **Report:** say what went wrong, such as hands or text, and Studio can run it again with a fix. Inspect Image has a vision model look for the fault.

**Iterate** is for working on one picture over many steps. Type a change and Studio rewrites the last prompt and makes the next step. Vary tries several takes on one change at once, and Continue From Here branches from any earlier picture, leaving the original trail as it was. Every trail is kept at an address of its own, and can be searched, renamed and pinned.

The viewer's Details show an item's whole family, from the original through each version, and what changed at each step.

## Decide Between Options

- **Compare** runs one prompt across several LoRA strengths, models, prompts, resolutions or seeds, up to 26 at once. LoRAs can be mixed, and compared with none at all. It shows the results in a grid or under a split divider. Choosing a winner likes it, so Taste learns from it.
- Existing pictures can be compared too: select them in the gallery and choose Compare.
- **Review** deals the gallery's unrated results one at a time, to like, dislike or skip.
- **Differences**, in the gallery's View menu, writes on each tile what sets it apart from the rest of its run.

## Ask for It in Chat

Chat talks to a text model that can use Studio for you: make, edit, animate and upscale media, look at the results, search the gallery, compare, rate and organise. Results appear in the conversation with their usual actions.

- **Attachments:** gallery items, images, PDFs and text files, as far as the model reads them.
- **Plans & Questions:** a longer request shows its steps as they are done, and Chat can ask a question with answers to press.
- **Tool Calls:** each one shows what it did, and can be changed and run again.
- **Steer:** send a message while a reply is running to redirect it, or let it wait its turn.
- **Versions:** edit a message or regenerate a reply, on another model if you like, and keep both. Fork a chat to try another direction.
- **Memory & Instructions:** Chat remembers what you ask it to across chats. Each chat can also have standing instructions, a variety level for its pictures and a saved preset.
- **Projects:** attach a chat to a Dream project and its replies keep to that project's brief.
- **Outside Tools:** with the MCP plugin, add other MCP servers in Settings › Chat and tick the ones each chat may use. Chat waits for your approval before calling a tool that may change something.

Chats can be searched, pinned, renamed and exported as Markdown. **Share…** in a chat's menu makes a page anyone with the link can read: the chat's title, its messages so far, and the pictures and videos in them, without your name or how the replies were made. What is said later joins only when you choose Update Link, and Revoke Link takes the page down. Chat has no tool that deletes work for good.

## Let Studio Work While You're Away

**Dream** makes images and videos while Radiance is idle and deals them as a deck of cards. Accept keeps a result without comment, Like keeps it and teaches Dream your taste, and Dislike sets it aside in Discards, with a reason if you give one. Steer Dream Toward This points the next ideas at a card, and each card says why Dream made it.

- **What It Makes:** new ideas, comparisons, short series following one character, and new takes on things you liked: changed, animated, extended or remade on a better model.
- **Projects:** a brief for Dream to work towards, with styles, things to avoid, preferred LoRAs and limits. Add pictures, posts, LoRAs or models as sources, and Dream can try them by itself.
- **Ideas:** the lists of actions, places, styles, moods and so on that new images draw from, each yours to add to, trim or empty.
- **Near-Twins:** a new idea whose picture is nearly the same as a recent one goes straight to Discards, where you can still accept it, once your comparisons show Dream how alike is too alike. It needs an embedding model.
- **Suggestions:** Dream proposes new projects and changes to existing ones, each with its evidence, for you to accept, edit or decline.
- **Kept Results:** Dream can upscale what you keep and extend kept videos to a chosen length.
- **Your Limits:** the mix, how far ideas stray, how many cards a day and how many can pile up unseen are all yours to set. People's own work always goes first, and Dream leaves cloud models alone past a set share of their quota.

**Taste** learns from what you rate, make, ask for, save and hide. Dream's page in the account menu shows what it learnt, where you can correct it, add your own likes, dislikes and notes, and choose where it applies: Chat, Dream, prompt writing or suggestions. Prompt Rules holds words every written prompt must include or must never have. Taste also points out when recent results start to look alike.

**Notifications** tell your browsers and phones when a chat reply is ready, a run finishes or fails, or Dream pauses or reaches its limit. You choose which.

## Browse Civitai & Reddit

Both open inside Studio from the menu on its name, and going back returns to where you were.

- **Civitai:** models, images and videos with search, filters, comments and the settings each item was made with. Install a LoRA into the Library, import one or all of a model's example images and videos, or go from a model to what others made with it. With your own Civitai key, your collections there and in Studio stay the same.
- **Reddit:** subreddits, users, search, posts and comments, read through Redlib without a Reddit account. Group subreddits into feeds, and gather posts in collections.
- **Bring It In:** import one item, a selection or a whole post. Studio keeps the prompt and settings an image carries from Automatic1111 or ComfyUI, so it can be recreated.
- **Add to Project:** sends a picture, post, LoRA or model straight to a Dream project.
- **Like & Dislike:** Like keeps an item in Liked, or in collections of your own, and Dislike hides it. Creators and subreddits can be hidden too. An item with a prompt also teaches Taste, and Dream can suggest projects from what you like.

## Organise & Share

- **Finding Things:** search prompts, titles and notes, and filter by model, LoRA, tag, rating, size, date and more. A vision model can title and tag results in the background. Save any combination as a view.
- **Grouping:** fold the gallery by run, chat or comparison, or gather items in collections.
- **Bringing Things In:** upload files or folders, paste a picture, import from a link, or share to Studio from another app where the phone or browser supports it.
- **Taking Things Out:** share a public link to an item or a chat and revoke it later, download a video or a GIF of it, download a selection as a ZIP, or export everything you haven't disliked from Settings › Account.
- **On a Phone:** Studio installs to the home screen and works by touch throughout. On a computer, `?` lists the keyboard shortcuts.

## Use Studio From Other Apps

With the MCP plugin, Studio is an MCP server. Claude Desktop, LibreChat, Open WebUI or any other client that speaks MCP over HTTP can do almost everything you can do in Studio, under your account's access: generate and edit, search the gallery, run comparisons, browse, manage projects and Taste, and, for administrators, look after the server. Passwords, keys and a few things you confirm in person stay in Studio.

Results come back with links that open without signing in. Tools that delete work for good are marked destructive, so a client can ask you first. [`setup.md`](setup.md#use-from-other-apps) shows how to connect one.

## Run Studio for Others

Studio works for one person with no sign-in, for a group with passwords, or with single sign-on.

- **Users & Groups:** each group sets which models and features its people may use.
- **Library:** models, LoRAs, templates and prompting guides in one place. With studio-agent, New finds a model on Hugging Face or a LoRA there or on Civitai, or takes a link or file. Fill Details reads a LoRA's source and file and suggests its name, family, trigger words and tags for you to check. Studio can also check for newer versions from Civitai, merge duplicates and restore an earlier version of a record.
- **Files:** with studio-agent, download, rename and delete model files, and edit how Radiance serves them.
- **Models in Memory:** load, park, pin and unload Radiance's models, and choose how they share its cards.
- **Workers, Usage & Performance:** what is running for whom, what has been made and how fast each model is.
- **Quality:** a vision model marks Dream's images, showing which settings work best on each model.
- **Benchmarks:** for image and video models, a smoke test and MediaBench, which measures their speed and memory and has a vision model score what they make. For text models, where they are installed, BetterBench measures speed, and microBenchmark and QualityBench score answers.
- **Upkeep:** when background work such as captions may run, and what to do with results nobody rates.

**Safety:** Studio refuses any sexualised request where anyone isn't clearly an adult. The check covers the prompt, the LoRAs' trigger words and everything the request was made from, needs no model to work, and can't be turned off by a setting, plugin or administrator.

## How the Parts Work Together

| From                           | You Can Go To                                                                                   |
| ------------------------------ | ----------------------------------------------------------------------------------------------- |
| Any gallery picture            | The composer, Iterate, Chat (Chat About This), a comparison, a collection, a Dream project      |
| An Iterate step                | A new branch, a video, and everything any picture offers                                        |
| A comparison                   | The composer to change its setup, Iterate from any side, or the same comparison again           |
| A chat                         | Its results in the gallery, the Dream project it follows, a tool call opened in the composer    |
| A Dream card                   | The same Animate, Edit, Recreate and Upscale menus, Chat, or more in its direction              |
| A Dream project                | Its chats, its results in the gallery and its cards in Dream                                    |
| A Civitai or Reddit find       | The gallery, the composer, the Library (LoRAs) or a Dream project                               |
| A LoRA or model in the Library | The composer, a comparison of the LoRA's strengths, what it made in the gallery                 |
| An item's Details              | The chat, comparison, trail, project, post or page it came from, and every version made from it |

Ratings are shared by all of them. A like in Chat, a comparison's winner and a card kept in Dream all show in the gallery, and what you like steers what Dream and suggestions offer next.
