param(
  [Parameter(Mandatory=$true)][string]$Action,
  [int]$X = 0,
  [int]$Y = 0,
  [string]$Out = "$env:TEMP\mc_shot.png",
  [string]$Key = "",
  [int]$Ms = 0,
  [int]$Width = 1024
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class McWin32 {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

$vkMap = @{
  'ENTER' = 0x0D; 'ESC' = 0x1B; 'SPACE' = 0x20; 'TAB' = 0x09; 'BACKSPACE' = 0x08;
  'UP' = 0x26; 'DOWN' = 0x28; 'LEFT' = 0x25; 'RIGHT' = 0x27;
  'W' = 0x57; 'A' = 0x41; 'S' = 0x53; 'D' = 0x44;
  'E' = 0x45; 'T' = 0x54; 'F' = 0x46; 'Q' = 0x51; 'R' = 0x52;
  'F3' = 0x72; 'F5' = 0x74; 'SHIFT' = 0x10; 'CTRL' = 0x11;
}

function Focus-Game {
  $p = Get-Process -Name 'Minecraft.Windows' -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if (-not $p) { throw 'Minecraft.Windows not running' }
  [McWin32]::ShowWindow($p.MainWindowHandle, 9) | Out-Null
  [McWin32]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
  Start-Sleep -Milliseconds 500
  return $p
}

switch ($Action) {
  'focus' {
    $p = Focus-Game
    $r = New-Object McWin32+RECT
    [McWin32]::GetWindowRect($p.MainWindowHandle, [ref]$r) | Out-Null
    Write-Output ("focused '{0}' rect=({1},{2})-({3},{4})" -f $p.MainWindowTitle, $r.Left, $r.Top, $r.Right, $r.Bottom)
  }
  'shot' {
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
    $g.Dispose()
    $h = [int]($b.Height * $Width / $b.Width)
    $small = New-Object System.Drawing.Bitmap $Width, $h
    $g2 = [System.Drawing.Graphics]::FromImage($small)
    $g2.InterpolationMode = 'HighQualityBicubic'
    $g2.DrawImage($bmp, 0, 0, $Width, $h)
    $g2.Dispose()
    $small.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose(); $small.Dispose()
    Write-Output "shot: $Out (${Width}x${h}, scale $($b.Width / $Width))"
  }
  'click' {
    Focus-Game | Out-Null
    [McWin32]::SetCursorPos($X, $Y) | Out-Null
    Start-Sleep -Milliseconds 120
    [McWin32]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 70
    [McWin32]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
    Write-Output "clicked ($X,$Y)"
  }
  'key' {
    Focus-Game | Out-Null
    if (-not $vkMap.ContainsKey($Key.ToUpper())) { throw "unknown key: $Key" }
    $vk = [byte]$vkMap[$Key.ToUpper()]
    [McWin32]::keybd_event($vk, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 80
    [McWin32]::keybd_event($vk, 0, 2, [UIntPtr]::Zero)
    Write-Output "key $Key"
  }
  'hold' {
    Focus-Game | Out-Null
    if (-not $vkMap.ContainsKey($Key.ToUpper())) { throw "unknown key: $Key" }
    $vk = [byte]$vkMap[$Key.ToUpper()]
    [McWin32]::keybd_event($vk, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds $Ms
    [McWin32]::keybd_event($vk, 0, 2, [UIntPtr]::Zero)
    Write-Output "held $Key for ${Ms}ms"
  }
  'move' {
    Focus-Game | Out-Null
    [McWin32]::SetCursorPos($X, $Y) | Out-Null
    Write-Output "moved ($X,$Y)"
  }
  default { throw "unknown action: $Action" }
}
