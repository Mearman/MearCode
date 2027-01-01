param([int]$x1,[int]$y1,[int]$x2,[int]$y2)
Add-Type -Namespace U -Name M -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f,int dx,int dy,uint d,System.UIntPtr e); [DllImport("user32.dll")] public static extern System.IntPtr WindowFromPoint(long p); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint p);'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
function Under($x,$y) { $p=[uint32]0; [void][U.M]::GetWindowThreadProcessId([U.M]::WindowFromPoint(([long]$y -shl 32) -bor $x),[ref]$p); "pointer $x,$y over $((Get-Process -Id $p).ProcessName)" }
Under $x1 $y1; Under $x2 $y2
function Ev($f,$dx=0) { [U.M]::mouse_event($f,$dx,0,0,[UIntPtr]::Zero) }
[void][U.M]::SetCursorPos($x1,$y1); Start-Sleep -Milliseconds 200; Ev 2; Start-Sleep -Milliseconds 200
1..25 | % { [void][U.M]::SetCursorPos([int]($x1+($x2-$x1)*$_/25),[int]($y1+($y2-$y1)*$_/25)); Ev 1 1; Start-Sleep -Milliseconds 40 }
1..3 | % { Ev 1 1; Start-Sleep -Milliseconds 150 }
$c=[System.Windows.Forms.Cursor]::Position; "pointer at $($c.X),$($c.Y)"
$b=New-Object System.Drawing.Bitmap 1024,768; $g=[System.Drawing.Graphics]::FromImage($b); $g.CopyFromScreen(0,0,0,0,$b.Size); $b.Save("$PSScriptRoot\shot-$([DateTime]::Now.Ticks).png")
Ev 4
