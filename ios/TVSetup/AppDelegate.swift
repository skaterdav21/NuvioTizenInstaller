import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
  var window: UIWindow?
  private var backgroundTask: UIBackgroundTaskIdentifier = .invalid

  func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
    let window = UIWindow(frame: UIScreen.main.bounds)
    window.rootViewController = MainViewController()
    window.makeKeyAndVisible()
    self.window = window
    return true
  }

  // iOS suspends apps soon after they leave the screen. Ask for the usual grace period so a
  // running upload can finish if the iPad is switched away for a moment.
  func applicationDidEnterBackground(_ application: UIApplication) {
    backgroundTask = application.beginBackgroundTask(withName: "tvsetup-job") { [weak self] in
      guard let self else { return }
      application.endBackgroundTask(self.backgroundTask)
      self.backgroundTask = .invalid
    }
  }

  func applicationWillEnterForeground(_ application: UIApplication) {
    if backgroundTask != .invalid {
      application.endBackgroundTask(backgroundTask)
      backgroundTask = .invalid
    }
  }
}
