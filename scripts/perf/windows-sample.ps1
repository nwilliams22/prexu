param([string]$Scenario,[int]$Duration=600,[int]$Interval=2,[string]$Out)
$ErrorActionPreference='Continue'
function Tree($rootPid){
  $all=Get-CimInstance Win32_Process
  $set=@{}; $set[[uint32]$rootPid]=1; $ch=$true
  while($ch){$ch=$false; foreach($p in $all){ if($set.ContainsKey([uint32]$p.ParentProcessId) -and -not $set.ContainsKey([uint32]$p.ProcessId)){$set[[uint32]$p.ProcessId]=1;$ch=$true}}}
  $all | ? { $set.ContainsKey([uint32]$_.ProcessId) }
}
function Kind($p){ if($p.Name -ne 'msedgewebview2.exe'){return $p.Name}; $c=$p.CommandLine; if($c -match '--type=(\S+)'){return 'webview2:'+$Matches[1]}; return 'webview2:browser' }
function DirMB($d){ if(Test-Path $d){ [math]::Round((Get-ChildItem $d -Recurse -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum/1MB,2)}else{0} }
$root=(Get-Process prexu | sort StartTime | select -First 1)
$dirs=@("$env:LOCALAPPDATA\com.prexu.client","$env:APPDATA\com.prexu.client","$env:LOCALAPPDATA\Prexu")
$d0=@{}; foreach($d in $dirs){$d0[$d]=DirMB $d}
$na0=(Get-NetAdapterStatistics | measure ReceivedBytes,SentBytes -Sum)
$cores=[Environment]::ProcessorCount
$samples=@(); $prev=@{}; $t0=Get-Date
while(((Get-Date)-$t0).TotalSeconds -lt $Duration){
  $ts=Get-Date; $tree=Tree $root.Id; $cur=@{}; $rss=0;$priv=0;$cpuD=0;$n=0;$thr=0;$kinds=@{}
  foreach($p in $tree){
    $pr=Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue; if(-not $pr){continue}
    $cpu=$pr.TotalProcessorTime.TotalSeconds; $cur[$p.ProcessId]=@($cpu,$ts)
    if($prev.ContainsKey($p.ProcessId)){ $cpuD+=($cpu-$prev[$p.ProcessId][0]) }
    $k=Kind $p; $kinds[$k]=1+[int]$kinds[$k]
    $rss+=$pr.WorkingSet64; $priv+=$pr.PrivateMemorySize64; $thr+=$pr.Threads.Count; $n++
  }
  if($prev.Count){ $dt=($ts-$prevTs).TotalSeconds; $cpup=100*$cpuD/$dt } else { $cpup=$null }
  $samples+=[pscustomobject]@{t=[math]::Round(($ts-$t0).TotalSeconds);procs=$n;rssMB=[math]::Round($rss/1MB,1);privMB=[math]::Round($priv/1MB,1);threads=$thr;cpuPct=$cpup;kinds=$kinds}
  $prev=$cur; $prevTs=$ts
  Start-Sleep -Seconds $Interval
}
$tree=Tree $root.Id
$io=($tree | measure ReadTransferCount,WriteTransferCount,OtherTransferCount -Sum | % { "$($_.Property)=$($_.Sum)" })
$handles=0; foreach($p in $tree){ $pr=Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue; if($pr){$handles+=$pr.HandleCount}}
$na1=(Get-NetAdapterStatistics | measure ReceivedBytes,SentBytes -Sum)
$d1=@{}; foreach($d in $dirs){$d1[$d]=DirMB $d}
$cp=($samples | ? cpuPct -ne $null | % cpuPct | sort)
$res=[pscustomobject]@{scenario=$Scenario;duration=$Duration;interval=$Interval;logicalCores=$cores;build='643fb32';
 rssMB_avg=[math]::Round(($samples|measure rssMB -Average).Average,1);rssMB_peak=($samples|measure rssMB -Maximum).Maximum;
 privMB_avg=[math]::Round(($samples|measure privMB -Average).Average,1);privMB_peak=($samples|measure privMB -Maximum).Maximum;
 cpuPct_avg_oneCore=[math]::Round(($cp|measure -Average).Average,2);cpuPct_p95=$cp[[int]($cp.Count*0.95)];cpuPct_peak=$cp[-1];
 procCountLast=$samples[-1].procs;kindsLast=$samples[-1].kinds;threadsLast=$samples[-1].threads;handles=$handles;
 rssFirstMB=$samples[0].rssMB;rssLastMB=$samples[-1].rssMB;ioCounters=$io;
 netAdapterDelta=@{rx=($na1|?{$_.Property -eq 'ReceivedBytes'}).Sum - ($na0|?{$_.Property -eq 'ReceivedBytes'}).Sum};
 diskMB_before=$d0;diskMB_after=$d1;samples=$samples}
$res | ConvertTo-Json -Depth 6 | Set-Content $Out
"done $Out"
