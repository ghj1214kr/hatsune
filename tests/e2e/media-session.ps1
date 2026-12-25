# Reads what the test app shows in the Windows media controls, or presses one of its buttons.
# Sessions of other apps are skipped by id and never read.
param([string]$AppId, [string]$Action, [double]$Position)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime

$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
function Wait-Operation($operation, $type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
  $null = $task.Wait(5000)
  $task.Result
}

$manager = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$properties = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]

$session = (Wait-Operation ($manager::RequestAsync()) $manager).GetSessions() |
  Where-Object { $_.SourceAppUserModelId -eq $AppId } | Select-Object -First 1
if ($null -eq $session) {
  "null"
  exit
}

switch ($Action) {
  "previous" { $null = Wait-Operation ($session.TrySkipPreviousAsync()) ([bool]) }
  "next" { $null = Wait-Operation ($session.TrySkipNextAsync()) ([bool]) }
  "play" { $null = Wait-Operation ($session.TryPlayAsync()) ([bool]) }
  "pause" { $null = Wait-Operation ($session.TryPauseAsync()) ([bool]) }
  "seek" {
    $ticks = [long]($Position * 10000000)
    $null = Wait-Operation ($session.TryChangePlaybackPositionAsync($ticks)) ([bool])
  }
}

$media = Wait-Operation ($session.TryGetMediaPropertiesAsync()) $properties
$timeline = $session.GetTimelineProperties()
ConvertTo-Json -Compress @{
  title    = $media.Title
  artist   = $media.Artist
  album    = $media.AlbumTitle
  cover    = $null -ne $media.Thumbnail
  playing  = $session.GetPlaybackInfo().PlaybackStatus -eq "Playing"
  position = $timeline.Position.TotalSeconds
  duration = $timeline.EndTime.TotalSeconds
}
