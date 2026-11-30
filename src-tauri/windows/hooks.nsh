; NSIS hooks of the Windows installer (tauri.conf.json bundle.windows.nsis).
;
; The deep-link plugin registers the mailto: URL class. Windows only offers
; an app as the default mail handler (Settings > Apps > Default apps) when it
; also declares the capability, which these hooks add for the current user.
; Windows never lets an installer make itself the default: the user picks it.

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\UplanceMail.mailto" "" "URL:MailTo Protocol"
  WriteRegStr HKCU "Software\Classes\UplanceMail.mailto" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\UplanceMail.mailto\DefaultIcon" "" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\UplanceMail.mailto\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  WriteRegStr HKCU "Software\Clients\Mail\Uplance Mail\Capabilities" "ApplicationName" "Uplance Mail"
  WriteRegStr HKCU "Software\Clients\Mail\Uplance Mail\Capabilities" "ApplicationDescription" "Uplance Mail for the desktop"
  WriteRegStr HKCU "Software\Clients\Mail\Uplance Mail\Capabilities\URLAssociations" "mailto" "UplanceMail.mailto"
  WriteRegStr HKCU "Software\RegisteredApplications" "Uplance Mail" "Software\Clients\Mail\Uplance Mail\Capabilities"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Classes\UplanceMail.mailto"
  DeleteRegKey HKCU "Software\Clients\Mail\Uplance Mail"
  DeleteRegValue HKCU "Software\RegisteredApplications" "Uplance Mail"
  ; The session cookies (src-tauri/src/jar.rs) in the Credential Manager: the
  ; keyring crate's generic credential "<user>.<service>". Kept when the
  ; uninstaller only runs as part of an update.
  ${If} $UpdateMode <> 1
    System::Call 'advapi32::CredDeleteW(w "session-cookies.cloud.uplance.mail.desktop", i 1, i 0) i .r0'
  ${EndIf}
!macroend
