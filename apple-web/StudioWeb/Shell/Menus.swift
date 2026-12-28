#if os(iOS)
  import UIKit

  /// The web app's menus as the system's own.
  enum Menus {
    /// A menu whose rows are read as it opens.
    static func deferred(_ id: String, page: StudioPage) -> UIDeferredMenuElement {
      .uncached { [weak page] done in
        Task {
          guard let page else { return done([]) }
          done(elements(await page.rows(of: id), of: id, page: page))
        }
      }
    }

    /// The menu of what is held.
    static func held(_ page: StudioPage?) -> UIDeferredMenuElement {
      .uncached { [weak page] done in
        Task {
          guard let page, let held = await page.held() else { return done([]) }
          done(elements(held.rows, of: held.id, page: page))
        }
      }
    }

    static func menu(_ rows: [Host.Row], of id: String, page: StudioPage) -> UIMenu {
      UIMenu(children: elements(rows, of: id, page: page))
    }

    private static func elements(_ rows: [Host.Row], of id: String, page: StudioPage) -> [UIMenuElement] {
      var groups: [(title: String, rows: [Host.Row])] = []
      for row in rows {
        if row.divider == true || row.section != nil || groups.isEmpty { groups.append((row.section ?? "", [])) }
        groups[groups.count - 1].rows.append(row)
      }
      let made = groups.map { group in (group.title, group.rows.map { element($0, of: id, page: page) }) }
      if made.count == 1, made[0].0.isEmpty { return made[0].1 }
      return made.map { UIMenu(title: $0.0, options: .displayInline, children: $0.1) }
    }

    private static func element(_ row: Host.Row, of id: String, page: StudioPage) -> UIMenuElement {
      let image = row.symbol.flatMap { UIImage(systemName: $0) }
      let detail = row.detail ?? row.hint
      let pick = UIAction(
        title: row.label, subtitle: detail, image: image,
        attributes: [row.danger == true ? .destructive : [], row.disabled == true ? .disabled : []],
        state: row.checked == true ? .on : .off
      ) { [weak page] _ in page?.pick(id, row.id) }
      guard let rows = row.rows else { return pick }
      var children =
        row.lazy == true
        ? [
          UIDeferredMenuElement.uncached { [weak page] done in
            Task {
              guard let page else { return done([]) }
              done(elements(await page.rows(of: id, under: row.id), of: id, page: page))
            }
          }
        ] : elements(rows, of: id, page: page)
      if row.split == true { children = [pick, UIMenu(options: .displayInline, children: children)] }
      return UIMenu(title: row.label, subtitle: detail, image: image, options: row.danger == true ? .destructive : [], children: children)
    }
  }
#endif
