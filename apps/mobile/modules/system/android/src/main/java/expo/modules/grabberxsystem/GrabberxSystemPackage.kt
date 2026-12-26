package expo.modules.grabberxsystem

import android.app.Application
import android.content.Context
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package

/** Installs [PcTrust] and [PcConnections] as the app process starts, before React Native, a background job or the widget makes a request. */
class GrabberxSystemPackage : Package {
  override fun createApplicationLifecycleListeners(context: Context?): List<ApplicationLifecycleListener> =
    listOf(
      object : ApplicationLifecycleListener {
        override fun onCreate(application: Application) {
          PcTrust.install(application)
          PcConnections.install()
        }
      },
    )
}
