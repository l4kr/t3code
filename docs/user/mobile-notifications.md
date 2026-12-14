# Mobile notifications

Get push alerts and Live Activities on iOS when agents finish, fail, or need your approval or input.

## Prerequisites

- On each host, put an APNs auth key for the iOS app in its `userdata` folder (`~/.t3/userdata` by default): `apns.json` containing `{"teamId": "<team id>", "keyId": "<key id>"}`, and the key itself as `AuthKey_<key id>.p8` beside it. Restart T3 Code on the host. It then sends notifications straight to Apple.
- Enable **Device Notifications** in **Settings → Notifications** on the phone. The app registers with every environment it connects to.
- Android does not receive push notifications.

## Live Activities

- **Live progress**: Enable **Live Activity Updates** in the app. Finished results stay visible for up to 15 minutes.

## Notes

- Ordinary alerts are muted while the mobile app is in the foreground, though viewing a thread on another device does not silence your phone.
