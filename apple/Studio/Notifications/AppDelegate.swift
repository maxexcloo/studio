import SwiftUI
import UserNotifications

/// Takes what the system hands an app only through its delegate: Apple's token, and a tapped notification.
final class AppDelegate: NSObject, UNUserNotificationCenterDelegate {
  weak var app: AppModel?

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
    // Held until a window shows the account, which may first have to sign in.
    if let link = (response.notification.request.content.userInfo["url"] as? String).flatMap(URL.init) { Inbox.shared.link = link }
  }

  /// An open app shows the event itself, so only the list keeps a notification that arrives then.
  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async
    -> UNNotificationPresentationOptions
  { [.list] }
}

#if os(iOS)
  extension AppDelegate: UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
      UNUserNotificationCenter.current().delegate = self
      return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
      app?.session?.notifications.registered(token)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
      app?.session?.notifications.refused(error)
    }
  }
#else
  extension AppDelegate: NSApplicationDelegate {
    func applicationWillFinishLaunching(_ notification: Notification) {
      UNUserNotificationCenter.current().delegate = self
    }

    func application(_ application: NSApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
      app?.session?.notifications.registered(token)
    }

    func application(_ application: NSApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
      app?.session?.notifications.refused(error)
    }
  }
#endif
