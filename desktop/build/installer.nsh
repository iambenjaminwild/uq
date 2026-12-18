; UQ Stage NSIS hooks — loaded via electron-builder `nsis.include`.
;
; After files are installed, offer an inbound firewall rule so phones on
; the LAN can reach the Stage. Per-user (non-elevated) installs cannot add
; machine-wide rules: netsh fails silently and Windows' own firewall
; prompt covers the first listen instead — that path is documented in
; DESKTOP.md. The macro runs in the install section context.

!macro customInstall
  MessageBox MB_YESNO|MB_ICONQUESTION \
    "Allow UQ Stage to accept connections from phones on your Wi-Fi?$\n$\nThis adds an inbound firewall rule for private networks only. Choose No to rely on Windows' own firewall prompt." \
    /SD IDYES IDNO uq_no_firewall
    ExecWait 'netsh advfirewall firewall add rule name="UQ Stage (Private)" dir=in action=allow program="$INSTDIR\UQ Stage.exe" enable=yes profile=private'
  uq_no_firewall:
!macroend

!macro customUnInstall
  ; best-effort cleanup of the optional rule
  ExecWait 'netsh advfirewall firewall delete rule name="UQ Stage (Private)"'
!macroend
