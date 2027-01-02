param([string]$op,[string]$a,[string]$b,[string]$c,[string]$d)
Add-Type -Namespace U -Name M -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f,int dx,int dy,uint d,System.UIntPtr e);'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
function Ev($f,$dx=0) { [U.M]::mouse_event($f,$dx,0,0,[UIntPtr]::Zero) }
switch ($op) {
  "click" { [void][U.M]::SetCursorPos([int]$a,[int]$b); Ev 1 1; Start-Sleep -Milliseconds 150; Ev 2; Start-Sleep -Milliseconds 80; Ev 4 }
  "move" { [void][U.M]::SetCursorPos([int]$a,[int]$b); Ev 1 1 }
  "drag" { [void][U.M]::SetCursorPos([int]$a,[int]$b); Start-Sleep -Milliseconds 200; Ev 2; Start-Sleep -Milliseconds 200
    1..20 | % { [void][U.M]::SetCursorPos([int]([int]$a+([int]$c-[int]$a)*$_/20),[int]([int]$b+([int]$d-[int]$b)*$_/20)); Ev 1 1; Start-Sleep -Milliseconds 30 }; Start-Sleep -Milliseconds 200; Ev 4 }
  "key" { [System.Windows.Forms.SendKeys]::SendWait($(if ($a -eq "shift+Tab") { "+{TAB}" } else { "{TAB}" })) }
  "type" { [System.Windows.Forms.SendKeys]::SendWait($a) }
  "shot" { $s=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object System.Drawing.Bitmap $s.Width,$s.Height; $g=[System.Drawing.Graphics]::FromImage($i); $g.CopyFromScreen(0,0,0,0,$i.Size); $i.Save("$PSScriptRoot\$a") }
}
