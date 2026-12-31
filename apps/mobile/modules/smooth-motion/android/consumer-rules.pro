# The native libraries find these by their full names (scripts/lsfg/src/android.rs, scripts/neural/src/android.rs, scripts/svpflow/smooth/src/android.rs).
# Without the rule a release build may rename a class or a method, and the first call to it ends the app.
-keep class expo.modules.grabberxsmooth.LsfgNative { native <methods>; }
-keep class expo.modules.grabberxsmooth.RifeNative { native <methods>; }
-keep class expo.modules.grabberxsmooth.SmoothNative { native <methods>; }
