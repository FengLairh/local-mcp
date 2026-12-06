!macro customInit
  StrCpy $INSTDIR "$LocalAppData\Programs\LocalMCP"
  ReadRegStr $R0 HKCU "${UNINSTALL_REGISTRY_KEY}" "InstallLocation"
  ${If} $R0 != ""
  ${AndIf} $R0 != "$LocalAppData\Programs\LocalMCP"
    DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY}"
  ${EndIf}
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command "$$h = [Environment]::GetFolderPath(\"UserProfile\"); $$rels = @(\".agents\skills\", \".codex\skills\", \".claude\skills\", \".cursor\skills\", \".gemini\config\skills\", \".gemini\antigravity\skills\", \".dsh\skills\", \".workbuddy\skills\", \".zcode\skills\", \".codeium\windsurf\skills\", \".config\opencode\skills\"); foreach ($$name in @(\"localmcp-mesh\", \"localmcp-calendar\")) { foreach ($$r in $$rels) { $$p = Join-Path (Join-Path $$h $$r) $$name; if (Test-Path -LiteralPath $$p) { $$it = Get-Item -LiteralPath $$p -Force -ErrorAction SilentlyContinue; if ($$it -and ($$it.Attributes -band [IO.FileAttributes]::ReparsePoint)) { cmd.exe /c rmdir \"$$p\" 2>$$null | Out-Null } elseif ((Test-Path -LiteralPath (Join-Path $$p \"mesh.mjs\")) -or (Test-Path -LiteralPath (Join-Path $$p \"calendar.mjs\"))) { Remove-Item -LiteralPath $$p -Recurse -Force -ErrorAction SilentlyContinue } } } }"'
    Pop $0
    Pop $1
  ${endIf}
!macroend
