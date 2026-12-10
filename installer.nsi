!include "MUI2.nsh"

Name "PaperArk"
OutFile "PaperArk-Setup.exe"
InstallDir "$PROGRAMFILES\PaperArk"
RequestExecutionLevel user

!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Section "Install"
  SetOutPath "$INSTDIR"
  File /r "release\PaperArk\*.*"
  CreateShortCut "$DESKTOP\PaperArk.lnk" "$INSTDIR\paperark.exe"
SectionEnd
