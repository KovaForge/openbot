!include LogicLib.nsh
!include "getProcessInfo.nsh"
Var pid

!if "${APP_FILENAME}" != "OpenBot KovaForge"
  !error "Unexpected KovaForge installation folder"
!endif
!ifdef UNINSTALL_REGISTRY_KEY_2
  !error "Unexpected alternate uninstall key"
!endif

!macro openBotReject
  SetErrorLevel 2
  MessageBox MB_OK|MB_ICONSTOP "OpenBot KovaForge requires its own current-user installation folder and cannot run elevated or remove profile data." /SD IDOK
  Quit
!macroend

!macro openBotCheckOptions
  ${if} ${UAC_IsAdmin}
  ${orIf} ${UAC_IsInnerInstance}
  ${orIf} ${isForAllUsers}
  ${orIf} ${isDeleteAppData}
    !insertmacro openBotReject
  ${endIf}
  ${GetParameters} $R0
  ${GetOptions} $R0 "/allusers" $R1
  ${ifNot} ${Errors}
    !insertmacro openBotReject
  ${endIf}
  ${GetOptions} $R0 "--delete-app-data" $R1
  ${ifNot} ${Errors}
    !insertmacro openBotReject
  ${endIf}
  !insertmacro GetDParameter $R0
  ${if} $R0 != ""
    !insertmacro openBotReject
  ${endIf}
  ClearErrors
!macroend

!ifdef BUILD_UNINSTALLER
  !macro customHeader
    !insertmacro openBotDirectoryFunctions
    !define openBotGetParameters "${GetParameters}"
    !define /redef GetParameters "!insertmacro openBotUnInitParameters"
  !macroend

  !macro openBotUnInitParameters OUT
    !define /redef GetParameters "${openBotGetParameters}"
    !insertmacro openBotCheckOptions
    ReadRegStr $R1 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} $R1 != ""
      !insertmacro openBotReject
    ${endIf}
    Call un.openBotCheckDirectory
    ${GetParameters} ${OUT}
  !macroend

  !define openBotPrefix "un."
!else
  !macro customHeader
    !insertmacro openBotDirectoryFunctions
  !macroend

  !macro preInit
    !insertmacro openBotCheckOptions
  !macroend

  !define openBotPrefix ""
!endif

!macro openBotCheckPath PATH
  System::Call 'kernel32::GetFileAttributesW(w "${PATH}") i.r0 ?e'
  Pop $1
  ${if} $0 == -1
    ${if} $1 != 2
    ${andIf} $1 != 3
      !insertmacro openBotReject
    ${endIf}
  ${else}
    IntOp $1 $0 & 0x400
    ${if} $1 != 0
      !insertmacro openBotReject
    ${endIf}
  ${endIf}
!macroend

!macro openBotProtectFolder FOLDER
  System::Call 'shlwapi::PathIsPrefixW(w "$INSTDIR", w "${FOLDER}") i.r0'
  System::Call 'shlwapi::PathIsPrefixW(w "${FOLDER}", w "$INSTDIR") i.r1'
  ${if} $0 != 0
  ${orIf} $1 != 0
    !insertmacro openBotReject
  ${endIf}
!macroend

!macro openBotDirectoryFunctions
Function ${openBotPrefix}openBotCheckDirectory
  SetShellVarContext current
  ${if} $LOCALAPPDATA == ""
  ${orIf} $INSTDIR != "$LOCALAPPDATA\Programs\${APP_FILENAME}"
    !insertmacro openBotReject
  ${endIf}
  !insertmacro openBotProtectFolder "$PROFILE\OpenBot"
  !insertmacro openBotProtectFolder "$APPDATA\OpenBot"
  !insertmacro openBotProtectFolder "$APPDATA\OpenBot KovaForge"
  !insertmacro openBotProtectFolder "$LOCALAPPDATA\Programs\OpenBot"
  !insertmacro openBotCheckPath "$LOCALAPPDATA"
  !insertmacro openBotCheckPath "$LOCALAPPDATA\Programs"
  !insertmacro openBotCheckPath "$INSTDIR"
  StrCpy $7 $0
  ReadRegStr $2 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $3 HKCU "${UNINSTALL_REGISTRY_KEY}" UninstallString
  ReadRegStr $4 HKCU "${INSTALL_REGISTRY_KEY}" ShortcutName
  ReadRegStr $5 HKCU "${INSTALL_REGISTRY_KEY}" MenuDirectory
  ReadRegStr $6 HKCU "${INSTALL_REGISTRY_KEY}" KovaForgeInstall
  !ifndef BUILD_UNINSTALLER
    ${if} $2 == ""
    ${andIf} $3 == ""
    ${andIf} $4 == ""
    ${andIf} $5 == ""
    ${andIf} $6 == ""
    ${andIf} $7 == -1
      ClearErrors
      Return
    ${endIf}
  !endif
  ${if} $2 != $INSTDIR
  ${orIf} $3 != '"$INSTDIR\${UNINSTALL_FILENAME}" /currentuser'
  ${orIf} $4 != "${SHORTCUT_NAME}"
  ${orIf} $5 != ""
  ${orIf} $6 != "${APP_ID}"
  ${orIfNot} ${FileExists} "$INSTDIR\${UNINSTALL_FILENAME}"
  ${orIf} ${FileExists} "$INSTDIR\OpenBot.exe"
    !insertmacro openBotReject
  ${endIf}
  !insertmacro openBotCheckPath "$INSTDIR\${UNINSTALL_FILENAME}"
  ClearErrors
FunctionEnd

!ifdef BUILD_UNINSTALLER
Function un.openBotCheckTree
  Exch $2
  Push $3
  Push $4
  Push $5
  StrLen $5 $2
  IntOp $5 $5 + 260
  ${if} $5 >= ${NSIS_MAX_STRLEN}
    !insertmacro openBotReject
  ${endIf}
  ClearErrors
  FindFirst $3 $4 "$2\*.*"
  ${if} ${Errors}
    !insertmacro openBotReject
  ${endIf}
  ${doWhile} $4 != ""
    ${if} $4 != "."
    ${andIf} $4 != ".."
      !insertmacro openBotCheckPath "$2\$4"
      IntOp $5 $0 & 0x10
      ${if} $5 != 0
        Push "$2\$4"
        Call un.openBotCheckTree
      ${endIf}
    ${endIf}
    FindNext $3 $4
  ${loop}
  FindClose $3
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  ClearErrors
FunctionEnd
!endif
!macroend

!macro openBotCheckMode
  ${if} $installMode != "CurrentUser"
  ${orIf} $hasPerMachineInstallation == "1"
    !insertmacro openBotReject
  ${endIf}
  Call ${openBotPrefix}openBotCheckDirectory
!macroend

!macro customInit
  !insertmacro openBotCheckMode
!macroend

!macro customUnInit
  !insertmacro openBotCheckMode
!macroend

!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customCheckAppRunning
  !ifndef BUILD_UNINSTALLER
    !insertmacro openBotCheckMode
  !endif
  !insertmacro IS_POWERSHELL_AVAILABLE
  System::Call 'shlwapi::StrChrW(w "$INSTDIR", i 39) p.r0'
  ${if} $0 != 0
    StrCpy $IsPowerShellAvailable 1
  ${endIf}
  Push $INSTDIR
  StrCpy $INSTDIR "$INSTDIR\"
  !insertmacro _CHECK_APP_RUNNING
  Pop $INSTDIR
!macroend

!macro customInstall
  ClearErrors
  WriteRegStr HKCU "${INSTALL_REGISTRY_KEY}" KovaForgeInstall "${APP_ID}"
  ${if} ${Errors}
    !insertmacro openBotReject
  ${endIf}
!macroend

!macro customUnInstall
  !insertmacro openBotCheckMode
  Push "$INSTDIR"
  Call un.openBotCheckTree
!macroend

!macro openBotRestrictInstallDirectory
  Push $0
  Push $1
  ReadEnvStr $0 USERDOMAIN
  ReadEnvStr $1 USERNAME
  nsExec::ExecToLog '"$SYSDIR\icacls.exe" "$INSTDIR" /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" "$0\$1:(OI)(CI)F" /Q'
  Pop $0
  ${if} $0 != 0
    !insertmacro openBotReject
  ${endIf}
  Pop $1
  Pop $0
!macroend

!macro openBotStartRestoredApp
  ReadRegStr $1 SHCTX "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${if} ${isUpdated}
  ${andIf} ${isForceRun}
  ${andIf} $1 == $INSTDIR
  ${andIf} ${FileExists} "$1\${APP_EXECUTABLE_FILENAME}"
  ${andIf} ${FileExists} "$1\resources\app.asar"
    HideWindow
    ${StdUtils.ExecShellAsUser} $0 "$1\${APP_EXECUTABLE_FILENAME}" "open" ""
  ${endIf}
!macroend

!macro customUnInstallCheck
  ${if} ${Errors}
    DetailPrint `Uninstall was not successful. Not able to launch uninstaller!`
    StrCpy $R0 2
  ${endIf}
  ${if} $R0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0" /SD IDOK
    DetailPrint `Uninstall was not successful. Uninstaller error code: $R0.`
    SetErrorLevel 2
    !insertmacro openBotStartRestoredApp
    Quit
  ${endIf}
  !insertmacro openBotCheckPath "$LOCALAPPDATA\Programs"
  !insertmacro openBotCheckPath "$INSTDIR"
  ${if} $0 != -1
    !insertmacro openBotReject
  ${endIf}
  ClearErrors
  CreateDirectory "$INSTDIR"
  ${if} ${Errors}
    !insertmacro openBotReject
  ${endIf}
  !insertmacro openBotRestrictInstallDirectory
!macroend

!macro customFinishPage
  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  Function openBotSkipFinishPageInUpdate
    ${if} ${isUpdated}
      ${if} ${isForceRun}
        HideWindow
        Call StartApp
      ${endIf}
      Abort
    ${endIf}
  FunctionEnd

  !define MUI_PAGE_CUSTOMFUNCTION_PRE openBotSkipFinishPageInUpdate
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !insertmacro MUI_PAGE_FINISH
!macroend
