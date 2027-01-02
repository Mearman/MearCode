param([string]$op,[string]$a,[string]$b,[string]$c,[string]$d)
Add-Type -Namespace U -Name M -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f,int dx,int dy,uint d,System.UIntPtr e); [DllImport("user32.dll")] public static extern void keybd_event(byte k,byte s,uint f,System.UIntPtr e);'
function Key($k) { [U.M]::keybd_event($k,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [U.M]::keybd_event($k,0,2,[UIntPtr]::Zero); Start-Sleep -Milliseconds 40 }
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
function Ev($f,$dx=0) { [U.M]::mouse_event($f,$dx,0,0,[UIntPtr]::Zero) }
switch ($op) {
  "click" { [void][U.M]::SetCursorPos([int]$a,[int]$b); Ev 1 1; Start-Sleep -Milliseconds 150; Ev 2; Start-Sleep -Milliseconds 80; Ev 4 }
  "move" { [void][U.M]::SetCursorPos([int]$a,[int]$b); Ev 1 1 }
  "drag" { [void][U.M]::SetCursorPos([int]$a,[int]$b); Start-Sleep -Milliseconds 200; Ev 2; Start-Sleep -Milliseconds 200
    1..20 | % { [void][U.M]::SetCursorPos([int]([int]$a+([int]$c-[int]$a)*$_/20),[int]([int]$b+([int]$d-[int]$b)*$_/20)); Ev 1 1; Start-Sleep -Milliseconds 30 }; Start-Sleep -Milliseconds 200; Ev 4 }
  "key" { if ($a -eq "shift+Tab") { [U.M]::keybd_event(0x10,0,0,[UIntPtr]::Zero) }; Key 9; if ($a -eq "shift+Tab") { [U.M]::keybd_event(0x10,0,2,[UIntPtr]::Zero) } }
  "type" { foreach ($l in $a.ToUpper().ToCharArray()) { Key ([byte][char]$l) } }
  "shot" { $s=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object System.Drawing.Bitmap $s.Width,$s.Height; $g=[System.Drawing.Graphics]::FromImage($i); $g.CopyFromScreen(0,0,0,0,$i.Size); $i.Save("$PSScriptRoot\$a") }
}
