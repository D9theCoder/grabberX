# No phone could pair over HTTPS

- **Releases:** the APKs of 1.2.0 and 1.2.8 were inspected and both have the fault. No release
  between them had a keep rule.
- **Effect:** pairing failed on Wi-Fi and on Tailscale alike. Phones paired earlier kept working over plain HTTP, but
  got no Google Drive access, and pairing again was the only way to get it.

## Cause

The phone trusts the PC's own certificate through `PcTrust` (ADR-18), which registers `PcTrustFactory` with Android's
security framework. The framework makes that class from its name. R8, which shrinks release builds, saw nobody make it,
and left an empty abstract class with no constructor. Android could not make it, went back to its own trust without an
error, and refused the PC's certificate.

## Why nothing caught it

- Debug and `apk:fast` builds skip R8, so the same code is whole there.
- The tests cover the pairing link and the PC's certificates, not the finished APK.
- `setTrustedPcs` answered `true` without checking that Android really used the factory, so the app reported a network
  problem ("Can't reach your PC") for what was a broken build.

## Fix

- `apps/mobile/modules/system/android/consumer-rules.pro` keeps the factory and the method Android looks up by name.
- `setTrustedPcs` now answers `false` when Android doesn't use the factory, and pairing says the build is at fault.

## Prevention

- `scripts/check-apk.mjs` fails a release build, in CI and in `npm run apk`, when a class or method found by name is
  gone. Anything new that is found by name (reflection, a security provider, a call from Python or JNI) gets a keep rule
  and a line there.
- A change to native code or to how the phone connects is tried in a release APK on a real phone before it is pushed.
- A fallback that hides a failure must report it.
