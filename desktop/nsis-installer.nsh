!macro customInit
  StrCpy $INSTDIR "$LocalAppData\Programs\LocalMCP"
  ReadRegStr $R0 HKCU "${UNINSTALL_REGISTRY_KEY}" "InstallLocation"
  ${If} $R0 != ""
  ${AndIf} $R0 != "$LocalAppData\Programs\LocalMCP"
    DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY}"
  ${EndIf}
!macroend
