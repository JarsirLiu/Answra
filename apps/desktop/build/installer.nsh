; Windows installer integration: add the install directory to PATH on install
; and remove it on uninstall. The command itself is still the installed answra.cmd.
!include "LogicLib.nsh"
!include "WordFunc.nsh"
!include "WinMessages.nsh"

!define ANSWRA_USER_ENV_KEY "Environment"
!define ANSWRA_MACHINE_ENV_KEY "SYSTEM\CurrentControlSet\Control\Session Manager\Environment"

!macro answraAddToPath
  Push $0
  Push $1
  ${if} $installMode == "all"
    ReadRegStr $0 HKLM "${ANSWRA_MACHINE_ENV_KEY}" "Path"
  ${else}
    ReadRegStr $0 HKCU "${ANSWRA_USER_ENV_KEY}" "Path"
  ${endif}
  ; WordAdd treats the semicolon-separated PATH as a word list and
  ; ignores case when checking for duplicates.
  ${WordAdd} "$0" ";" "+$INSTDIR" $1
  ${if} $installMode == "all"
    WriteRegExpandStr HKLM "${ANSWRA_MACHINE_ENV_KEY}" "Path" "$1"
  ${else}
    WriteRegExpandStr HKCU "${ANSWRA_USER_ENV_KEY}" "Path" "$1"
  ${endif}
  SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
  Pop $1
  Pop $0
!macroend

!macro answraRemoveFromPath
  Push $0
  Push $1
  ${if} $installMode == "all"
    ReadRegStr $0 HKLM "${ANSWRA_MACHINE_ENV_KEY}" "Path"
  ${else}
    ReadRegStr $0 HKCU "${ANSWRA_USER_ENV_KEY}" "Path"
  ${endif}
  ${if} $0 != ""
    ${un.WordAdd} "$0" ";" "-$INSTDIR" $1
    ${if} $installMode == "all"
      WriteRegExpandStr HKLM "${ANSWRA_MACHINE_ENV_KEY}" "Path" "$1"
    ${else}
      WriteRegExpandStr HKCU "${ANSWRA_USER_ENV_KEY}" "Path" "$1"
    ${endif}
    SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
  ${endif}
  Pop $1
  Pop $0
!macroend

!macro customInstall
  !insertmacro answraAddToPath
!macroend

!macro customUnInstall
  !insertmacro answraRemoveFromPath
!macroend
