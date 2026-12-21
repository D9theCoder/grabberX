# Android's security framework makes this by its name (PcTrustProvider). Without the rule the release build empties the
# class, Android quietly uses its own trust instead, and no phone can pair over HTTPS.
-keep class expo.modules.grabberxsystem.PcTrustFactory { <init>(); }
# X509TrustManagerExtensions and Conscrypt look for the (chain, authType, host) form by name.
-keepclassmembers class expo.modules.grabberxsystem.PinFallbackTrustManager {
  public java.util.List checkServerTrusted(java.security.cert.X509Certificate[], java.lang.String, java.lang.String);
}
