' Runs `git pull --ff-only` in the repo without flashing a console window.
' Called by the "Unbroken auto-update" scheduled task (see auto-update.ps1).
' Args: <git.exe> <repo folder>.  Log: %LOCALAPPDATA%\Unbroken\update.log
Set args = WScript.Arguments
If args.Count < 2 Then WScript.Quit 1
git = args(0)
repo = args(1)

Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
logDir = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\Unbroken"
If Not fso.FolderExists(logDir) Then fso.CreateFolder logDir
logFile = logDir & "\update.log"

' Keep the log small.
If fso.FileExists(logFile) Then
  If fso.GetFile(logFile).Size > 200000 Then fso.DeleteFile logFile
End If

cmd = "cmd /c echo [%date% %time%] >> """ & logFile & """ & """ & git & """ -C """ & repo & """ pull --ff-only >> """ & logFile & """ 2>&1"
WScript.Quit sh.Run(cmd, 0, True)
