import Foundation
import StudioKit

/// A message ready to draw. Rows compare by their stamp alone, so a long chat costs a glance.
nonisolated struct ChatRow: Identifiable, Equatable, Sendable {
  enum Body: Equatable, Sendable {
    case said(ChatMessage)
    /// None while it is being written, when its words are the thread's own.
    case reply(ChatReply?)
  }

  let id: Int
  /// Which view it has: its own, or the one its words were written in, so finishing builds nothing again.
  var place: Int
  let body: Body
  /// The first message the model still sees, when earlier ones fell outside its context.
  let startsContext: Bool
  fileprivate(set) var stamp = 0

  static func == (a: Self, b: Self) -> Bool { a.id == b.id && a.place == b.place && a.stamp == b.stamp }

  fileprivate init(id: Int, body: Body, startsContext: Bool) {
    (self.id, place, self.body, self.startsContext) = (id, id, body, startsContext)
  }

  /// The reply being written.
  static func writing(_ place: Int) -> Self { Self(id: place, body: .reply(nil), startsContext: false) }

  fileprivate func same(as other: Self) -> Bool { body == other.body && startsContext == other.startsContext }
}

/// One message of a reply: its words, and the calls it made with what came of them.
nonisolated struct ChatReply: Equatable, Sendable {
  let message: ChatMessage
  let blocks: [MarkdownBlock]
  /// The words of the newest reply as they were written, which it keeps until the next message.
  let live: [LiveBlock]
  let thought: Thought?
  let runs: [CallRun]
  /// The last message of its turn, once the turn is over: it holds the reply's actions.
  let ends: Bool
  /// Of the newest turn.
  let last: Bool
  /// A question in it still waits for its answer.
  let answerable: Bool
  let versions: ChatVersions?
  let made: StoreGallerySet?

  struct Thought: Equatable, Sendable {
    let text: String
    let seconds: Int
  }
}

/// Calls of one tool that follow one another, which fold into one line.
nonisolated struct CallRun: Equatable, Sendable, Identifiable {
  var calls: [ChatCall]
  let folds: Bool

  var id: String { calls[0].id }
  /// What its calls looked at, each once.
  var context: String {
    calls.map(\.info.context).reduce(into: [String]()) { if !$1.isEmpty, !$0.contains($1) { $0.append($1) } }.joined(separator: ", ")
  }
}

/// A tool call with what came of it.
nonisolated struct ChatCall: Equatable, Sendable, Identifiable {
  struct Step: Equatable, Sendable {
    let words: String
    let done: Bool
  }

  enum Shape: Equatable, Sendable {
    /// Something made, or being made, as a card with its results.
    case makes
    case looks
    /// Waits for the person to allow it.
    case held
    case asks([MarkdownBlock], choices: [String])
    case plan([Step])
  }

  let id: String
  let name: String
  let title: String
  let arguments: JSONValue
  let shape: Shape
  let done: Bool
  let reruns: Bool
  let outcome: CallOutcome
  let info: CallInfo
  let links: [CallLink]
  let inputs: CallInputs?
  /// What it asked for as one line, unless its heading already says so.
  let asked: String
  /// Its result wasn't kept, so the chat's own media stands in for it.
  let lost: Bool
}

/// Reads a chat's messages into rows away from the main actor, keeping what it read of each.
actor ThreadReader {
  struct Source: Sendable {
    var messages: [ChatMessage]
    var running: Bool
    var contextFrom: Int?
    var runs: [String: StoreGallerySet]
    var thoughts: [Int: ChatReply.Thought]
    var names: CallNames
  }

  struct Reading: Sendable {
    var rows: [ChatRow]
    var queued: [ChatMessage]
    /// The runs its calls queued, newest first.
    var jobs: [Int]
  }

  private var words: [Int: (text: String, blocks: [MarkdownBlock])] = [:]
  private var calls: [String: (arguments: String, result: String?, call: ChatCall)] = [:]
  private var rows: [Int: ChatRow] = [:]
  private var names = CallNames()
  private var stamp = 0
  private var growing = GrowingMarkdown()
  private var growingTurn = ""
  /// The turns drawn as growing text, which stay so rather than be drawn again once another follows.
  private var live: Set<String> = []

  func read(_ source: Source) -> Reading {
    if source.names != names { (names, calls) = (source.names, [:]) }
    let messages = source.messages.filter { ($0.queue ?? "").isEmpty }
    let lastTurn = messages.last?.turn
    if let lastTurn { live.insert(lastTurn) }
    let facts = Facts(messages)
    let context = source.contextFrom.flatMap { from in
      messages.contains { $0.id < from } ? messages.first { $0.id >= from }?.id : nil
    }
    var next: [Int: ChatRow] = [:]
    var shown: [ChatRow] = []
    var jobs: [Int] = []
    for message in messages {
      let body: ChatRow.Body
      switch message.role {
      case "user": body = .said(message)
      case "assistant":
        let waits = source.running && message.turn == lastTurn
        let runs = runs(of: message, facts, waits: waits)
        jobs += runs.flatMap { $0.calls.flatMap(\.outcome.jobs) }
        body = .reply(
          ChatReply(
            message: message, blocks: blocks(of: message), live: live.contains(message.turn) ? LiveBlock.blocks(blocks(of: message)) : [],
            thought: source.thoughts[message.id], runs: runs,
            ends: facts.ends[message.turn] == message.id && !waits, last: message.turn == lastTurn,
            answerable: message.turn == lastTurn && !waits,
            versions: facts.versions[message.id], made: source.runs[message.turn]))
      default: continue
      }
      var row = ChatRow(id: message.id, body: body, startsContext: message.id == context)
      if let old = rows[message.id], old.same(as: row) {
        row = old
      } else {
        stamp += 1
        row.stamp = stamp
      }
      next[message.id] = row
      shown.append(row)
    }
    rows = next
    return Reading(rows: shown, queued: source.messages.filter { !($0.queue ?? "").isEmpty }, jobs: jobs.reversed())
  }

  /// The words of a reply being written, reading again only its end.
  func grow(_ text: String, turn: String) -> [LiveBlock] {
    if turn != growingTurn { (growing, growingTurn) = (GrowingMarkdown(), turn) }
    return LiveBlock.blocks(growing.read(text))
  }

  private func blocks(of message: ChatMessage) -> [MarkdownBlock] {
    guard let text = message.content, !text.isEmpty else { return [] }
    if let known = words[message.id], known.text == text { return known.blocks }
    let blocks = Markdown.blocks(text)
    words[message.id] = (text, blocks)
    return blocks
  }

  /// What a pass over the messages tells of each turn.
  private struct Facts {
    var results: [String: String] = [:]
    var ends: [String: Int] = [:]
    var versions: [Int: ChatVersions] = [:]
    var plans: [String: String] = [:]

    init(_ messages: [ChatMessage]) {
      var asker = 0
      var first: ChatVersions?
      for message in messages {
        switch message.role {
        case "user": first = nil
        case "assistant":
          asker = message.id
          first = first ?? message.versions
          versions[message.id] = first
          // A turn shows only its newest plan, ticked as far as the reply got.
          for call in message.toolCalls where call.function.name == "plan" { plans[message.turn] = "\(message.id):\(call.id)" }
        default: if let call = message.toolCallId { results["\(asker):\(call)"] = message.content ?? "" }
        }
        if message.role != "tool" { ends[message.turn] = message.id }
      }
    }
  }

  private static let lists: Set<String> = ["queue", "control_queue"]

  private func runs(of message: ChatMessage, _ facts: Facts, waits: Bool) -> [CallRun] {
    var runs: [CallRun] = []
    for called in message.toolCalls {
      let key = "\(message.id):\(called.id)"
      let plan = facts.plans[message.turn] == key
      guard let call = call(called, key: key, result: facts.results[key], waits: waits, newestPlan: plan) else { continue }
      let folds = call.shape != .makes && !call.lost
      if folds, let last = runs.last, last.folds, last.calls[0].name == call.name {
        runs[runs.count - 1].calls.append(call)
      } else {
        runs.append(CallRun(calls: [call], folds: folds))
      }
    }
    return runs
  }

  /// A call as it draws; nothing for a plan a newer one replaced.
  private func call(_ called: RadianceChatCall, key: String, result: String?, waits: Bool, newestPlan: Bool) -> ChatCall? {
    // A call a stop or restart cut short has no result, and waits for none once its reply ends.
    let result = result ?? (waits ? nil : #"{"error":"Stopped"}"#)
    let name = called.function.name
    if name == "plan", !newestPlan { return nil }
    let written = called.function.arguments
    if let known = calls[key], known.arguments == written, known.result == result { return known.call }
    let arguments = JSONValue(json: written) ?? .null
    let value = result.flatMap { JSONValue(json: $0) }
    let outcome = value.map(CallOutcome.init) ?? CallOutcome()
    let reruns = names.makers.contains(name)
    let makes = !Self.lists.contains(name) && (reruns || !outcome.jobs.isEmpty)
    let lost = name == "generate" && result != nil && outcome.error == nil && outcome.jobs.isEmpty && !outcome.held
    let shape: ChatCall.Shape =
      if outcome.held {
        .held
      } else if name == "ask", outcome.error == nil {
        .asks(Markdown.blocks(arguments["question"].string), choices: arguments["choices"].strings)
      } else if name == "plan", outcome.error == nil {
        .plan(arguments["steps"].records.compactMap { step in
          step["step"].string.isEmpty ? nil : ChatCall.Step(words: step["step"].string, done: step["done"].bool == true)
        })
      } else {
        makes ? .makes : .looks
      }
    let info = shape == .looks ? CallInfo(name, arguments: arguments, result: value, names: names) : CallInfo()
    let asked = Words.line(arguments)
    let call = ChatCall(
      id: called.id, name: name, title: names.tool(name), arguments: arguments, shape: shape, done: result != nil, reruns: reruns,
      outcome: outcome, info: info, links: value.map { CallLink.links(name, $0) } ?? [], inputs: makes ? CallInputs(name, arguments) : nil,
      asked: asked == info.context ? "" : asked, lost: lost)
    calls[key] = (written, result, call)
    return call
  }

  private typealias Words = CallWords
}
