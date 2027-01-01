param([int]$x1,[int]$y1,[int]$x2,[int]$y2)
Add-Type -Namespace U -Name M -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f,int dx,int dy,uint d,System.UIntPtr e);'
function Ev($f,$dx=0) { [U.M]::mouse_event($f,$dx,0,0,[UIntPtr]::Zero) }
[void][U.M]::SetCursorPos($x1,$y1); Start-Sleep -Milliseconds 200; Ev 2; Start-Sleep -Milliseconds 200
1..25 | % { [void][U.M]::SetCursorPos([int]($x1+($x2-$x1)*$_/25),[int]($y1+($y2-$y1)*$_/25)); Ev 1 1; Start-Sleep -Milliseconds 40 }
1..3 | % { Ev 1 1; Start-Sleep -Milliseconds 150 }
Ev 4
