# Keeps this clone of Unbroken up to date.
#
# Registers a scheduled task that runs `git pull --ff-only` here at logon and
# once a day (catching up if the PC was off). The extension notices the new
# version in manifest.json within 15 minutes and reloads itself.
#
#   powershell -ExecutionPolicy Bypass -File scripts\auto-update.ps1          # install / refresh
#   powershell -ExecutionPolicy Bypass -File scripts\auto-update.ps1 -Now     # install and pull now
#   powershell -ExecutionPolicy Bypass -File scripts\auto-update.ps1 -Remove  # uninstall
param([switch]$Remove, [switch]$Now)
$ErrorActionPreference = 'Stop'

$name = 'Unbroken auto-update'
if ($Remove) {
  Unregister-ScheduledTask -TaskName $name -Confirm:$false
  Write-Output "Removed scheduled task '$name'."
  return
}

$repo = Split-Path -Parent $PSScriptRoot
$git = (Get-Command git).Source
$vbs = Join-Path $PSScriptRoot 'update-hidden.vbs'

$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`" `"$git`" `"$repo`""
$triggers = @(
  (New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"),
  (New-ScheduledTaskTrigger -Daily -At '12:00')
)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $name -Action $action -Trigger $triggers -Settings $settings `
  -Description "git pull --ff-only in $repo (Unbroken Chrome extension)" -Force | Out-Null
Write-Output "Scheduled task '$name' installed for $repo (at logon + daily 12:00)."
Write-Output "Log: $env:LOCALAPPDATA\Unbroken\update.log"

if ($Now) {
  Start-ScheduledTask -TaskName $name
  Write-Output 'Pull started.'
}
