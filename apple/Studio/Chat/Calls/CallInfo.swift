import Foundation
import StudioKit

/// Names for what a call holds by ID.
nonisolated struct CallNames: Equatable, Sendable {
  var models: [String: String] = [:]
  var loras: [String: String] = [:]
  /// The tools' own titles, and those whose calls make something.
  var tools: [String: String] = [:]
  var makers: Set<String> = []

  func model(_ id: String) -> String { models[id] ?? id }
  func lora(_ id: String) -> String { loras[id] ?? id }
  func tool(_ name: String) -> String { tools[name] ?? CallWords.title(name) }
}

/// What a call looked up or changed: its scope and count for its heading, and rows or named lines for
/// when it is opened.
nonisolated struct CallInfo: Equatable, Sendable {
  struct Row: Equatable, Sendable {
    var title: String
    var badges: [String] = []
    var detail = ""
  }

  struct Line: Equatable, Sendable {
    let name: String
    let value: String
  }

  var context = ""
  var badge = ""
  var rows: [Row] = []
  var lines: [Line] = []

  var copyText: String {
    (lines.map { "\($0.name): \($0.value)" }
      + rows.map { row in
        [row.title, row.badges.isEmpty ? "" : "(\(row.badges.joined(separator: ", ")))", row.detail].filter { !$0.isEmpty }
          .joined(separator: " — ")
      }).joined(separator: "\n")
  }

  private init(context: String = "", badge: String = "", rows: [Row] = [], lines: KeyValuePairs<String, String> = [:]) {
    self.context = context
    self.badge = badge
    self.rows = rows.map { row in Row(title: row.title, badges: row.badges.filter { !$0.isEmpty }, detail: row.detail) }
    self.lines = lines.compactMap { $1.isEmpty ? nil : Line(name: $0, value: $1) }
  }

  init() {}

  init(_ tool: String, arguments: JSONValue, result: JSONValue?, names: CallNames) {
    guard let result else {
      context = Words.clip(Words.line(arguments), 48)
      return
    }
    if !result["error"].string.isEmpty { return }
    self = Self.known(tool, arguments, result, names) ?? Self.other(arguments, result)
  }

  private typealias Words = CallWords

  private static func known(_ tool: String, _ args: JSONValue, _ value: JSONValue, _ names: CallNames) -> CallInfo? {
    switch tool {
    case "models": models(args, value, names)
    case "loras": loras(args, value, names)
    case "library": library(args, value)
    case "taste", "edit_taste", "tidy_taste", "rate_lora", "refresh_taste": taste(tool, args, value, names)
    case "dream", "judge_dream": dream(tool, args, value, names)
    case "project", "edit_project", "delete_project": project(value, names)
    case "chat_presets": presets(value, names)
    case "characters": characters(value)
    case "queue", "control_queue": queue(tool, args, value, names)
    case "comparisons", "variants": comparisons(value, names)
    case "storyboard": storyboard(value)
    case "preferences", "set_preferences": preferences(tool, args, value, names)
    case "suggest_loras", "suggest_prompt", "rewrite_prompt", "suggest_negative", "inspect_image": assistant(tool, value, names)
    case "civitai", "civitai_save": civitai(args, value)
    case "reddit", "reddit_look", "reddit_save": reddit(args, value)
    default: nil
    }
  }

  // MARK: Models & Library

  private static func models(_ args: JSONValue, _ value: JSONValue, _ names: CallNames) -> CallInfo {
    let kind = args["kind"].string
    let models = value.records
    return CallInfo(
      context: kind.isEmpty ? "" : Words.kind(kind),
      badge: tally(models.count, "Model"),
      rows: models.map { model in
        let caps = model["capabilities"]
        let own = caps["kind"].string.isEmpty && !model["chat"].isNothing ? "chat" : caps["kind"].string
        let defaults = model["defaultFor"].strings
        let usual = defaults.isEmpty ? "" : defaults == [own] ? "Default" : "Default: " + defaults.map(Words.kind).joined(separator: ", ")
        let voices = model["voices"].list.count
        return Row(
          title: names.model(model["id"].string),
          badges: [
            kind.isEmpty ? Words.kind(own) : "", Words.title(model["tier"].string), usual,
            model["editsImages"].isNothing ? "" : "Edits", caps["loras"].isNothing ? "" : "LoRAs",
            caps["provider"].string == "cloud" || !caps["cloud"].isNothing ? "Cloud" : "",
            own == "video" && !caps["audio"].isNothing ? "Audio" : "",
          ],
          detail: join([
            caps["references"].isNothing ? "" : "References", caps["videoClips"].isNothing ? "" : "Video Clips",
            voices > 0 ? Words.count(voices, "Voice") : "",
          ]))
      })
  }

  private static func loras(_ args: JSONValue, _ value: JSONValue, _ names: CallNames) -> CallInfo? {
    let model = names.model(args["model"].string)
    if value.isList {
      return CallInfo(
        context: model, badge: tally(value.records.count, "LoRA"),
        rows: value.records.map { lora in
          Row(
            title: names.lora(lora["name"].string.isEmpty ? lora["id"].string : lora["name"].string),
            badges: [strength(lora["strength"], lora["strengthRange"]), lora["editOnly"].isNothing ? "" : "Edit Only"],
            detail: Words.clip(lora["description"].string))
        })
    }
    guard value.isRecord else { return nil }
    if args["action"].string == "stacks" {
      let stacks = value["saved"].records + value["liked"].records
      return CallInfo(
        context: "Stacks", badge: tally(stacks.count, "Stack"),
        rows: stacks.map { stack in
          Row(
            title: stack["name"].string.isEmpty ? "Often Liked Together" : stack["name"].string,
            badges: [stack["liked"].int.map { $0 > 0 ? Words.count($0, "Like") : "" } ?? ""],
            detail: stack["loras"].records.map { "\(names.lora($0["name"].string)) \($0["strength"].number.map(Words.number) ?? "")" }
              .joined(separator: ", "))
        })
    }
    let record = value["catalogue"], data = record["data"]
    let id = value["id"].string.isEmpty ? args["name"].string : value["id"].string
    let title = record["name"].string.isEmpty ? names.lora(id) : record["name"].string
    let slider = [data["slider"]["positive"].string, data["slider"]["negative"].string].filter { !$0.isEmpty }
    let status = value["available"].bool.map { $0 ? "Available" : "Not Loaded" } ?? ""
    return CallInfo(
      context: title, badge: status,
      lines: [
        "Name": title, "Model": model, "Status": status, "Strength": strength(data["strength"], data["strengthRange"]),
        "Role": Words.title(data["role"].string), "Base": data["base"].string,
        "Triggers": (slider.isEmpty ? data["triggers"].strings : slider).joined(separator: ", "),
        "Tags": data["tags"].strings.prefix(10).joined(separator: ", "), "Description": record["description"].string,
      ])
  }

  private static func library(_ args: JSONValue, _ value: JSONValue) -> CallInfo? {
    let kind = Words.title(args["kind"].string)
    let query = args["query"].string
    let context = join([kind, query.isEmpty ? Words.title(args["action"].string) : query])
    let record = value["record"]
    if record.isRecord {
      let name = record["name"].string.isEmpty ? record["id"].string : record["name"].string
      let history = value["history"].list.count
      return CallInfo(
        context: name.isEmpty ? context : name, badge: history > 0 ? Words.count(history, "Version") : kind,
        lines: [
          "Name": name, "Kind": Words.title(record["kind"].string), "Description": record["description"].string,
          "Version": record["version"].int.map(String.init) ?? "",
        ])
    }
    guard value.isList || value["items"].isList else { return nil }
    let records = value.isList ? value.records : value["items"].records
    return CallInfo(
      context: context, badge: tally(records.count, "Record"),
      rows: records.map { record in
        Row(
          title: record["name"].string.isEmpty ? record["id"].string : record["name"].string,
          badges: [Words.title(record["data"]["kind"].string), Words.title(record["data"]["role"].string), record["data"]["base"].string],
          detail: Words.clip(record["description"].string))
      })
  }

  private static func characters(_ value: JSONValue) -> CallInfo? {
    if value.isList {
      let views = ["face", "body", "scene", "angle", "expressions", "turnaround"]
      return CallInfo(
        badge: tally(value.records.count, "Character"),
        rows: value.records.map { character in
          let pictures = views.count { (character[$0].int ?? 0) > 0 }
          return Row(
            title: character["name"].string.isEmpty ? "Character #\(character["id"].int ?? 0)" : character["name"].string,
            badges: [pictures > 0 ? Words.count(pictures, "Reference") : ""], detail: Words.clip(character["appearance"].string))
        })
    }
    guard !value["name"].string.isEmpty else { return nil }
    return CallInfo(
      context: value["name"].string, badge: "Saved",
      lines: ["Name": value["name"].string, "Appearance": value["appearance"].string])
  }

  // MARK: Work

  private static func queue(_ tool: String, _ args: JSONValue, _ value: JSONValue, _ names: CallNames) -> CallInfo? {
    func row(_ job: JSONValue) -> Row {
      let prompt = job["prompt"].string
      return Row(
        title: Words.clip(prompt.isEmpty ? "\(Words.kind(job["kind"].string)) #\(job["id"].int ?? 0)" : prompt, 100),
        badges: [Words.status(job["status"].string), Words.kind(job["kind"].string), names.model(job["model"].string)])
    }
    let action = Words.title(args["action"].string)
    if tool == "control_queue" {
      if value.isList {
        return CallInfo(context: action, badge: tally(value.records.count, "Job"), rows: value.records.map(row))
      }
      guard value.isRecord else { return nil }
      let paused = value["held"].bool ?? value["paused"].bool
      var info = generic(value)
      info.context = action
      info.badge = value["cleared"].int.map { "\($0) Cleared" } ?? paused.map { $0 ? "Paused" : "Running" } ?? "Done"
      return info
    }
    guard value.isRecord else { return nil }
    if value["job"].isRecord { return CallInfo(badge: Words.status(value["job"]["status"].string), rows: [row(value["job"])]) }
    let jobs = value["jobs"].records, waiting = value["waiting"].records
    let active = jobs.filter { $0["status"].string == "running" }
    let paused = value["queue"]["paused"].bool == true || value["queue"]["held"].bool == true
    let state = join([
      paused ? "Paused" : "", active.isEmpty ? "" : "\(active.count) Running", waiting.isEmpty ? "" : "\(waiting.count) Waiting",
    ])
    let services = value["services"].records.map { service in
      let name = service["name"].string.isEmpty ? service["id"].string : service["name"].string
      return "\(name): \(Words.title(service["status"].string.isEmpty ? service["state"].string : service["status"].string))"
    }
    return CallInfo(
      badge: !state.isEmpty ? state : jobs.isEmpty ? "Idle" : Words.count(jobs.count, "Recent Job"),
      rows: (waiting.isEmpty ? Array(jobs.prefix(10)) : active + waiting).map(row),
      lines: ["Queue": paused ? "Paused" : "Running", "Services": join(services)])
  }

  private static func comparisons(_ value: JSONValue, _ names: CallNames) -> CallInfo? {
    guard value.isRecord else { return nil }
    if value["comparisons"].isList {
      let all = value["comparisons"].records
      return CallInfo(
        badge: all.isEmpty ? "None" : Words.count(all.count, "Comparison"),
        rows: all.map { comparison in
          let sides = comparison["variants"].list.count
          return Row(
            title: comparison["title"].string.isEmpty ? "Comparison #\(comparison["id"].int ?? 0)" : comparison["title"].string,
            badges: [Words.status(comparison["status"].string), sides > 0 ? Words.count(sides, "Variant") : ""],
            detail: Words.clip(comparison["prompt"].string, 120))
        })
    }
    if value["jobIds"].isList {
      let jobs = value["jobIds"].list.count
      return CallInfo(badge: jobs > 0 ? "\(Words.count(jobs, "Job")) Waiting" : "Created")
    }
    let sides = value["variants"].records
    guard !sides.isEmpty || !value["title"].string.isEmpty else { return nil }
    return CallInfo(
      context: value["title"].string, badge: sides.isEmpty ? "" : Words.count(sides.count, "Variant"),
      rows: sides.enumerated().map { at, side in
        let letter = String(UnicodeScalar(UInt8(65 + at % 26)))
        let label = side["label"].string, model = names.model(side["model"].string)
        return Row(
          title: "\(letter) · \(!label.isEmpty ? label : model.isEmpty ? "Variant \(letter)" : model)",
          badges: [label.isEmpty ? "" : model, Words.status(side["status"].string)])
      })
  }

  private static func storyboard(_ value: JSONValue) -> CallInfo? {
    guard value.isRecord else { return nil }
    if value["storyboards"].isList {
      let all = value["storyboards"].records
      return CallInfo(
        badge: tally(all.count, "Storyboard"),
        rows: all.map { board in
          let brief = Words.clip(board["brief"].string, 80)
          return Row(
            title: !board["title"].string.isEmpty ? board["title"].string : brief.isEmpty ? "Untitled Storyboard" : brief,
            badges: [tally(board["shots"].int ?? 0, "Shot")])
        })
    }
    let shots = value["shots"].records
    return CallInfo(
      context: value["title"].string, badge: tally(shots.count, "Shot"),
      rows: shots.map {
        Row(title: Words.clip($0["prompt"].string, 120), badges: ["\(Words.number($0["seconds"].number ?? 0)) s"], detail: $0["camera"].string)
      })
  }

  private static func preferences(_ tool: String, _ args: JSONValue, _ value: JSONValue, _ names: CallNames) -> CallInfo? {
    guard value.isRecord else { return nil }
    let chosen = value["preferences"], stats = value["stats"]
    let made = [(stats["images"].int ?? 0, "Image", "Images"), (stats["videos"].int ?? 0, "Video", "Videos"), (stats["audio"].int ?? 0, "Audio", "Audio")]
    let total = made.reduce(0) { $0 + $1.0 }
    let role = Words.title(value["role"].string)
    return CallInfo(
      badge: tool == "set_preferences" ? (args["reset"].isNothing ? "Saved" : "Reset") : total > 0 ? Words.count(total, "Item") : role,
      lines: [
        "Image Model": names.model(chosen["imageModel"].string), "Video Model": names.model(chosen["videoModel"].string),
        "Edit Model": names.model(chosen["editModel"].string), "Text Model": names.model(chosen["textModel"].string), "Role": role,
        "Gallery": join(made.map { $0.0 > 0 ? Words.count($0.0, $0.1, $0.2) : "" }),
      ])
  }

  private static func assistant(_ tool: String, _ value: JSONValue, _ names: CallNames) -> CallInfo? {
    guard value.isRecord else { return nil }
    switch tool {
    case "suggest_loras":
      let picks = value["loras"].records
      return CallInfo(
        badge: tally(picks.count, "Pick"),
        rows: picks.map {
          Row(
            title: names.lora($0["name"].string.isEmpty ? $0["id"].string : $0["name"].string), badges: [strength($0["strength"], .null)],
            detail: Words.clip($0["reason"].string))
        })
    case "suggest_prompt":
      let ideas = value["steps"].records
      return CallInfo(
        badge: ideas.isEmpty ? "" : Words.count(ideas.count, "Idea"),
        rows: ideas.map { Row(title: $0["label"].string.isEmpty ? "Suggestion" : $0["label"].string, detail: $0["request"].string) })
    case "inspect_image":
      let issue = value["issue"].string
      return CallInfo(
        badge: !issue.isEmpty ? "Issue Found" : value["status"].string == "clear" ? "No Issues" : "Not Checked",
        lines: ["Issue": issue, "Result": value["reason"].string])
    default:
      return CallInfo(
        badge: tool == "rewrite_prompt" ? "Rewritten" : "Ready",
        lines: [tool == "rewrite_prompt" ? "Prompt" : "Negative": value["text"].string, "Negative Prompt": value["negative"].string])
    }
  }

  private static func presets(_ value: JSONValue, _ names: CallNames) -> CallInfo? {
    guard value.isRecord else { return nil }
    if !value["deleted"].string.isEmpty { return CallInfo(context: value["deleted"].string, badge: "Deleted") }
    func row(_ preset: JSONValue, everyone: Bool = false) -> Row {
      let thinking = Words.title(preset["thinking"].string)
      return Row(
        title: preset["name"].string,
        badges: [names.model(preset["model"].string), thinking.isEmpty ? "" : "Thinking \(thinking)", everyone ? "Everyone" : ""],
        detail: Words.clip(preset["instructions"].string))
    }
    if !value["name"].string.isEmpty { return CallInfo(context: value["name"].string, badge: "Saved", rows: [row(value)]) }
    let rows = value["own"].records.map { row($0) } + value["everyone"].records.map { row($0, everyone: true) }
    return CallInfo(badge: tally(rows.count, "Preset"), rows: rows)
  }

  // MARK: Taste & Dream

  private static func taste(_ tool: String, _ args: JSONValue, _ value: JSONValue, _ names: CallNames) -> CallInfo? {
    if tool == "rate_lora" {
      let rating = args["rating"].string
      return CallInfo(
        context: names.lora(args["name"].string), badge: rating == "none" ? "Cleared" : rating.isEmpty ? "Updated" : Words.title(rating))
    }
    guard value.isRecord else { return nil }
    func side(_ side: JSONValue) -> [String] {
      side["refs"].records.compactMap { ref in
        let id = ref["id"].string, kind = ref["kind"].string
        guard !id.isEmpty else { return nil }
        let name = kind == "models" ? names.model(id) : kind == "loras" ? names.lora(id) : id
        return name + (!ref["always"].isNothing ? " (Always)" : !ref["never"].isNothing ? " (Never)" : "")
      } + (side["text"].string.isEmpty ? [] : [side["text"].string])
    }
    func words(_ key: String, _ fields: String...) -> [String] {
      value[key].list.map { item in item.isRecord ? fields.map { item[$0].string }.first { !$0.isEmpty } ?? "" : item.string }.filter { !$0.isEmpty }
    }
    let likes = side(value["likes"]), avoids = side(value["dislikes"])
    let notes = words("notes", "text", "note"), suggestions = words("suggestions", "title")
    let counts = join([
      likes.isEmpty ? "" : Words.count(likes.count, "Like"), avoids.isEmpty ? "" : Words.count(avoids.count, "Avoid"),
      suggestions.isEmpty ? "" : Words.count(suggestions.count, "Suggestion"),
    ])
    return CallInfo(
      badge: tool == "edit_taste" ? "Saved" : !counts.isEmpty ? counts : notes.isEmpty ? "Empty" : Words.count(notes.count, "Note"),
      lines: [
        "Likes": likes.joined(separator: ", "), "Avoids": avoids.joined(separator: ", "),
        "Applies To": value["areas"].strings.map(Words.title).joined(separator: ", "),
        "Cast": value["cast"].strings.prefix(6).joined(separator: "; "), "Notes": join(notes.prefix(6)),
        "Learnt": words("asks", "phrase", "text").prefix(6).joined(separator: ", "), "Suggestions": join(suggestions.prefix(6)),
      ])
  }

  private static func dream(_ tool: String, _ args: JSONValue, _ value: JSONValue, _ names: CallNames) -> CallInfo? {
    guard value.isRecord else { return nil }
    let action = args["action"].string
    if tool == "judge_dream" {
      var info = generic(value)
      info.context = Words.title(action)
      info.badge = ["pause": "Paused", "resume": "Running", "settings": "Saved"][action] ?? "Done"
      return info
    }
    if action == "status" {
      let ready = (value["image"]["ready"].int ?? 0) + (value["video"]["ready"].int ?? 0)
      let paused = value["paused"].bool == true || value["running"].bool == false
      func line(_ kind: JSONValue) -> String {
        join([
          kind["ready"].int.map { "\($0) Ready" } ?? "",
          kind["today"].int.map { today in kind["limit"].int.map { "\(today) of \($0) Today" } ?? "\(today) Today" } ?? "",
        ])
      }
      let inbox = value["inbox"].int ?? value["proposals"].list.count
      return CallInfo(
        context: "Status", badge: paused ? "Paused" : "\(ready) Ready",
        lines: [
          "State": paused ? "Paused" : "Running", "Images": line(value["image"]), "Videos": line(value["video"]),
          "Inbox": inbox > 0 ? Words.count(inbox, "Suggestion") : "",
        ])
    }
    if value["cards"].isList {
      let cards = value["cards"].records
      let context = join([Words.kind(args["kind"].string), Words.title(args["source"].string), names.model(args["model"].string)])
      return CallInfo(
        context: context.isEmpty ? "Deck" : context, badge: cards.isEmpty ? "Empty Deck" : Words.count(cards.count, "Card"),
        rows: cards.map { card in
          let words = [card["prompt"].string, card["subject"].string].first { !$0.isEmpty } ?? "Card #\(card["id"].int ?? 0)"
          var models: [String] = []
          for job in card["jobs"].records {
            let name = job["modelName"].string.isEmpty ? names.model(job["model"].string) : job["modelName"].string
            if !models.contains(name) { models.append(name) }
          }
          return Row(title: Words.clip(words, 100), badges: [Words.kind(card["kind"].string)] + models + [Words.title(card["source"].string)])
        })
    }
    if action == "inbox" || value["proposals"].isList {
      let all = value["proposals"].isList ? value["proposals"].records : value["items"].records
      return CallInfo(
        context: "Inbox", badge: all.isEmpty ? "Empty" : Words.count(all.count, "Suggestion"),
        rows: all.map {
          let kind = Words.title($0["kind"].string)
          return Row(title: $0["title"].string.isEmpty ? kind : $0["title"].string, badges: [kind], detail: Words.clip($0["why"].string))
        })
    }
    if action == "discards", value["results"].isList {
      let all = value["results"].records
      let more = value["nextCursor"].string.isEmpty ? "" : "+"
      return CallInfo(
        context: "Discards", badge: all.isEmpty ? "None" : "\(all.count)\(more) \(all.count == 1 ? "Discard" : "Discards")",
        rows: all.map {
          let kind = Words.kind($0["kind"].string)
          return Row(title: Words.clip($0["prompt"].string.isEmpty ? kind : $0["prompt"].string, 100), badges: [kind, Words.title($0["reason"].string)])
        })
    }
    return nil
  }

  private static func project(_ value: JSONValue, _ names: CallNames) -> CallInfo? {
    guard value.isRecord else { return nil }
    if value["projects"].isList {
      let all = value["projects"].records
      return CallInfo(
        badge: tally(all.count, "Project"),
        rows: all.map {
          Row(
            title: $0["name"].string.isEmpty ? "Project #\($0["id"].int ?? 0)" : $0["name"].string,
            badges: [$0["enabled"].bool == false ? "Paused" : "Active", $0["favoured"].isNothing ? "" : "Favoured"],
            detail: Words.clip($0["brief"]["description"].string))
        })
    }
    if value["sources"].isList {
      let all = value["sources"].records
      return CallInfo(
        context: "Sources", badge: tally(all.count, "Source"),
        rows: all.map { source in
          Row(
            title: ["title", "name", "link"].map { source[$0].string }.first { !$0.isEmpty } ?? "Source #\(source["id"].int ?? 0)",
            badges: [Words.title(source["kind"].string), Words.title(source["site"].string)])
        })
    }
    guard !value["name"].string.isEmpty else { return nil }
    let brief = value["brief"]
    return CallInfo(
      context: value["name"].string, badge: value["enabled"].bool == false ? "Paused" : "Active",
      lines: [
        "Name": value["name"].string, "Brief": brief["description"].string, "Styles": brief["styles"].string, "Avoid": brief["avoid"].string,
        "LoRAs": brief["loras"].strings.map(names.lora).joined(separator: ", "),
        "Models": value["constraints"]["models"].strings.map(names.model).joined(separator: ", "),
      ])
  }

  // MARK: Browse

  private static func civitai(_ args: JSONValue, _ value: JSONValue) -> CallInfo? {
    guard value.isRecord else { return nil }
    if value["items"].isList {
      let all = value["items"].records
      let models = all.contains { !$0["type"].string.isEmpty && !$0["name"].string.isEmpty }
      return CallInfo(
        context: join([args["query"].string, Words.title(args["kind"].string), args["base_model"].string]),
        badge: all.isEmpty ? "None" : Words.count(all.count, models ? "Model" : "Item"),
        rows: all.map { item in
          if models {
            return Row(
              title: item["name"].string,
              badges: [item["type"].string, item["creator"].string, item["versions"].records.first?["baseModel"].string ?? ""],
              detail: item["tags"].strings.prefix(6).joined(separator: ", "))
          }
          let kind = Words.title(item["kind"].string), likes = item["likes"].int ?? 0
          return Row(
            title: Words.clip(item["prompt"].string.isEmpty ? "\(kind.isEmpty ? "Media" : kind) #\(item["id"].int ?? 0)" : item["prompt"].string, 100),
            badges: [kind, item["model"].string, item["baseModel"].string, likes > 0 ? "\(likes) Likes" : ""])
        })
    }
    guard !value["name"].string.isEmpty, !value["type"].string.isEmpty else { return nil }
    let versions = value["versions"].records
    return CallInfo(
      context: value["name"].string, badge: join([value["type"].string, versions.isEmpty ? "" : Words.count(versions.count, "Version")]),
      lines: [
        "Creator": value["creator"].string, "Base": Set(versions.map { $0["baseModel"].string }).filter { !$0.isEmpty }.sorted().joined(separator: ", "),
        "Triggers": versions.flatMap { $0["trainedWords"].strings }.prefix(8).joined(separator: ", "),
        "Tags": value["tags"].strings.prefix(10).joined(separator: ", "), "Description": Words.clip(value["description"].string, 240),
      ])
  }

  private static func reddit(_ args: JSONValue, _ value: JSONValue) -> CallInfo? {
    let posts = value["posts"].isList ? value["posts"].records : value["items"].records
    if posts.contains(where: { !$0["title"].string.isEmpty || !$0["subreddit"].string.isEmpty }) {
      return CallInfo(
        context: args["path"].string, badge: Words.count(posts.count, "Post"),
        rows: posts.map { post in
          let media = post["media"].list.count, subreddit = post["subreddit"].string
          return Row(
            title: Words.clip(post["title"].string.isEmpty ? "Post \(post["id"].string)" : post["title"].string, 110),
            badges: [
              subreddit.isEmpty ? "" : "r/\(subreddit)", post["score"].int.map { "\($0) pts" } ?? "",
              media > 0 ? Words.count(media, "Media", "Media") : "",
            ], detail: Words.clip(post["prompt"].string, 120))
        })
    }
    let post = value["post"]
    guard post.isRecord else { return nil }
    let comments = value["comments"].list.count
    func prefixed(_ mark: String, _ name: String) -> String { name.isEmpty ? "" : mark + name }
    return CallInfo(
      context: prefixed("r/", post["subreddit"].string), badge: comments > 0 ? Words.count(comments, "Comment") : "Post",
      lines: [
        "Title": post["title"].string, "Author": prefixed("u/", post["author"].string), "Score": post["score"].int.map(String.init) ?? "",
        "Prompt": Words.clip(post["prompt"].string, 200), "Text": Words.clip(post["text"].string, 240),
      ])
  }

  // MARK: Anything Else

  private static func other(_ args: JSONValue, _ value: JSONValue) -> CallInfo {
    var info = generic(value)
    info.context = Words.clip(Words.line(args), 48)
    if value.isList {
      info.badge = value.list.isEmpty ? "None" : Words.count(value.list.count, "Item")
      let rows = value.records.compactMap { record -> Row? in
        let title = label(record)
        let detail = ["description", "summary", "reason"].map { record[$0].string }.first { !$0.isEmpty } ?? ""
        return title.isEmpty ? nil : Row(title: title, detail: Words.clip(detail))
      }
      if rows.count == value.list.count { (info.rows, info.lines) = (rows, []) }
    } else if let list = value.entries.first(where: { !$0.value.list.isEmpty })?.value.list {
      info.badge = Words.count(list.count, "Item")
    } else if !value["status"].string.isEmpty {
      info.badge = Words.status(value["status"].string)
    } else if let count = value["count"].int {
      info.badge = Words.count(count, "Item")
    }
    return info
  }

  private static func generic(_ value: JSONValue) -> CallInfo {
    var info = CallInfo()
    if value.isRecord {
      info.lines = value.entries.compactMap { key, value in
        let text = ["note", "person"].contains(key) ? "" : describe(value)
        return text.isEmpty ? nil : Line(name: Words.title(key), value: text)
      }
    } else {
      let text = describe(value)
      if !text.isEmpty { info.lines = [Line(name: value.isList ? "Items" : "Result", value: text)] }
    }
    return info
  }

  private static func label(_ value: JSONValue) -> String {
    if value.isRecord {
      return ["name", "title", "label", "repo", "username", "email", "path", "id", "model"].map { value[$0].string }.first { !$0.isEmpty } ?? ""
    }
    if value.isList { return "" }
    return value.number.map(Words.number) ?? value.bool.map { $0 ? "Yes" : "No" } ?? value.string
  }

  private static func describe(_ value: JSONValue) -> String {
    if value.isList {
      if value.list.isEmpty { return "None" }
      let labels = value.list.map(label).filter { !$0.isEmpty }
      guard labels.count == value.list.count else { return Words.count(value.list.count, "Item") }
      return labels.prefix(8).joined(separator: ", ") + (labels.count > 8 ? " and \(labels.count - 8) More" : "")
    }
    let label = label(value)
    if !label.isEmpty || !value.isRecord { return Words.clip(label, 240) }
    return join(value.entries.filter { !describe($0.value).isEmpty }.prefix(4).map { "\(Words.title($0.key)): \(describe($0.value))" })
  }

  private static func strength(_ value: JSONValue, _ range: JSONValue) -> String {
    let ends = range.list.compactMap(\.number).map(Words.number)
    let span = ends.count == 2 ? "\(ends[0])–\(ends[1])" : ""
    guard let strength = value.number.map(Words.number) else { return span }
    return span.isEmpty ? "Strength \(strength)" : "\(strength) (\(span))"
  }

  /// "3 Models", or "No Models".
  private static func tally(_ count: Int, _ one: String) -> String { count > 0 ? Words.count(count, one) : "No \(one)s" }

  private static func join(_ parts: some Sequence<String>) -> String { parts.filter { !$0.isEmpty }.joined(separator: " · ") }
}

nonisolated extension JSONValue {
  /// Whether it says no as JavaScript reads it: absent, false, zero or empty text.
  var isNothing: Bool {
    switch self {
    case .null, .bool(false), .number(0), .string(""): true
    default: false
    }
  }
}
