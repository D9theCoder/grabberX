; An uninstall takes "Start grabberX with Windows" along. An update runs the uninstaller too, and must leave it.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "grabberX"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "grabberX"
  ${endIf}
!macroend
