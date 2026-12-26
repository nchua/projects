import Foundation
import UserNotifications
import UIKit

@MainActor
class NotificationManager: NSObject, ObservableObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationManager()

    @Published var isAuthorized = false
    @Published var pendingDeepLink: String?

    private var deviceTokenHex: String?

    override private init() {
        super.init()
        UNUserNotificationCenter.current().delegate = self
        Task { await checkAuthorizationStatus() }
    }

    // MARK: - Authorization

    func requestAuthorization() async {
        do {
            let granted = try await UNUserNotificationCenter.current().requestAuthorization(
                options: [.alert, .badge, .sound]
            )
            isAuthorized = granted
            if granted {
                await MainActor.run {
                    UIApplication.shared.registerForRemoteNotifications()
                }
            }
        } catch {
            #if DEBUG
            print("DEBUG: Notification authorization error: \(error)")
            #endif
        }
    }

    func checkAuthorizationStatus() async {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        isAuthorized = settings.authorizationStatus == .authorized
    }

    /// Prompt for notification permission only while undetermined (ARISE v2
    /// §11: triggered on dismissal of the post-save celebration in LogView —
    /// the ask lands right after the user's best moment). A no-op once the
    /// user has decided either way.
    func requestAuthorizationIfNeeded() async {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        guard settings.authorizationStatus == .notDetermined else { return }
        await requestAuthorization()
    }

    // MARK: - Device Token Registration

    func registerDeviceToken(_ tokenData: Data) {
        let hex = tokenData.map { String(format: "%02x", $0) }.joined()
        deviceTokenHex = hex
        #if DEBUG
        print("DEBUG: Device token registered: \(hex.prefix(16))...")
        #endif

        Task {
            do {
                try await APIClient.shared.registerDeviceToken(hex)
            } catch {
                #if DEBUG
                print("DEBUG: Failed to register device token with backend: \(error)")
                #endif
            }
        }
    }

    func deactivateDeviceToken() async {
        guard let hex = deviceTokenHex else { return }
        do {
            try await APIClient.shared.deactivateDeviceToken(hex)
        } catch {
            #if DEBUG
            print("DEBUG: Failed to deactivate device token: \(error)")
            #endif
        }
    }

    // MARK: - Local Notification Schedulers

    func scheduleStreakAtRiskNotification(currentStreak: Int) {
        guard currentStreak > 0 else { return }

        cancelNotification(identifier: "streak_at_risk")

        let content = UNMutableNotificationContent()
        content.title = "STREAK WARNING"
        content.body = "Complete a quest today to maintain your \(currentStreak)-day streak!"
        content.sound = .default
        content.userInfo = ["type": "streak_at_risk"]

        // 8 PM today
        var dateComponents = Calendar.current.dateComponents([.year, .month, .day], from: Date())
        dateComponents.hour = 20
        dateComponents.minute = 0

        let trigger = UNCalendarNotificationTrigger(dateMatching: dateComponents, repeats: false)
        let request = UNNotificationRequest(identifier: "streak_at_risk", content: content, trigger: trigger)

        UNUserNotificationCenter.current().add(request) { error in
            #if DEBUG
            if let error { print("DEBUG: Failed to schedule streak notification: \(error)") }
            #endif
        }
    }

    // MARK: - Cancel Helpers

    func cancelNotification(identifier: String) {
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [identifier])
    }

    func cancelStreakReminder() {
        cancelNotification(identifier: "streak_at_risk")
    }

    /// Call right after a workout saves: drops today's streak warning when the
    /// workout is for today, without waiting for the next Status reload.
    func workoutLogged(on date: Date) {
        guard Calendar.current.isDateInToday(date) else { return }
        cancelStreakReminder()
    }

    func cancelAllPendingNotifications() {
        UNUserNotificationCenter.current().removeAllPendingNotificationRequests()
    }

    // MARK: - UNUserNotificationCenterDelegate

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        // Show banner even when app is in foreground
        completionHandler([.banner, .sound])
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let userInfo = response.notification.request.content.userInfo
        if let type = userInfo["type"] as? String {
            Task { @MainActor in
                self.pendingDeepLink = type
            }
        }
        completionHandler()
    }
}
