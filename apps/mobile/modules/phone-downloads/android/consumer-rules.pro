# grabberx_engine.py calls this by name, which the release build would otherwise shorten.
-keep interface expo.modules.grabberxdownloads.LineSink { *; }
-keepclassmembers class * implements expo.modules.grabberxdownloads.LineSink { public void onLine(java.lang.String, java.lang.String); }
