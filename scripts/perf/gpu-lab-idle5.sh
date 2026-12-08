#!/bin/bash
# BAD-641 idle Home 5 min on hardware GL. usage: idle5.sh <binary> <tag> <secs>
APP=$1; tag=$2; SECS=${3:-300}
d=$HOME/bad641/ev/$tag; mkdir -p "$d"
export PREXU_QA_SILENT=1 GDK_BACKEND=wayland
export XDG_CONFIG_HOME=$HOME/bad691/profile/config XDG_DATA_HOME=$HOME/bad691/profile/data XDG_CACHE_HOME=$HOME/bad691/profile/cache
tree() { pgrep -u prexu-gpu -x -f "$APP|prexu"; pgrep -u prexu-gpu -f 'WebKit(Web|Network|GPU)Process'; }
snap() { local p; for p in $(tree | sort -u); do
  [ -r /proc/$p/stat ] || continue
  awk -v p=$p '{print p, $14+$15}' /proc/$p/stat
  awk -v p=$p '/ctxt/{c+=$2} END{print p, "ctx", c}' /proc/$p/status
done; }
"$APP" >"$d/app.log" 2>&1 & app=$!
trap 'kill $app 2>/dev/null; sleep 1; pkill -u prexu-gpu -f WebKit 2>/dev/null; pkill -x -u prexu-gpu prexu 2>/dev/null; true' EXIT
sleep 30
cp /proc/loadavg $d/load-before; cp /proc/pressure/cpu $d/psi-before
spectacle -b -n -f -o $d/home.png 2>/dev/null
CLK=$(getconf CLK_TCK)
read -r _ u n s i rest < /proc/stat; ST0=$((u+n+s+i))
T0=$(date +%s.%N)
python3 - "$SECS" "$d" "$CLK" <<'PY'
import os,subprocess,sys,time,json,re
secs=int(sys.argv[1]); d=sys.argv[2]; clk=int(sys.argv[3])
def pids():
    out=set()
    for p in os.listdir('/proc'):
        if not p.isdigit(): continue
        try: cmd=open(f'/proc/{p}/cmdline','rb').read().replace(b'\0',b' ').decode()
        except: continue
        try: uid=os.stat(f'/proc/{p}').st_uid
        except: continue
        if uid!=os.getuid(): continue
        if 'bad641-prexu' in cmd or 'WebKitWebProcess' in cmd or 'WebKitNetworkProcess' in cmd or 'WebKitGPUProcess' in cmd: out.add(int(p))
    return out
def cpu(p):
    f=open(f'/proc/{p}/stat').read().rsplit(')',1)[1].split(); return int(f[11])+int(f[12])
def ctx(p):
    t=0
    for l in open(f'/proc/{p}/status'):
        if l.startswith(('voluntary_ctxt_switches','nonvoluntary_ctxt_switches')): t+=int(l.split()[1])
    return t
def mem(p):
    r=pss=0
    for l in open(f'/proc/{p}/smaps_rollup'):
        if l.startswith('Pss:'): pss=int(l.split()[1])
    for l in open(f'/proc/{p}/status'):
        if l.startswith('VmRSS'): r=int(l.split()[1])
    return r,pss
P=pids(); base={p:(cpu(p),ctx(p)) for p in P}
t0=time.time(); rows=[]; gpu=[]
while time.time()-t0<secs:
    time.sleep(5)
    cur=pids(); r=pss=0
    for p in cur:
        try: a,b=mem(p); r+=a; pss+=b
        except: pass
    g=subprocess.run(['nvidia-smi','--query-gpu=utilization.gpu,memory.used','--format=csv,noheader,nounits'],capture_output=True,text=True).stdout.strip()
    rows.append((time.time()-t0,len(cur),r/1024,pss/1024,g))
end={}
for p in P:
    try: end[p]=(cpu(p),ctx(p))
    except: pass
el=time.time()-t0
cpu_s=sum(end[p][0]-base[p][0] for p in end)/clk
cs=sum(end[p][1]-base[p][1] for p in end)
per={p:round((end[p][0]-base[p][0])/clk/el*100,2) for p in end}
rs=[x[2] for x in rows]; ps=[x[3] for x in rows]
gu=[int(x[4].split(',')[0]) for x in rows]
res=dict(elapsed=el,procs=max(x[1] for x in rows),cpu_pct_avg_of_one_core=round(cpu_s/el*100,2),per_pid_cpu_pct=per,
 ctx_switches_per_s=round(cs/el,1),rss_mb_avg=round(sum(rs)/len(rs),1),rss_mb_peak=round(max(rs),1),pss_mb_avg=round(sum(ps)/len(ps),1),pss_mb_peak=round(max(ps),1),
 gpu_util_pct_avg=round(sum(gu)/len(gu),1),gpu_util_pct_max=max(gu),gpu_mem_mb_samples=[x[4].split(',')[1].strip() for x in rows][::6])
json.dump(res,open(d+'/result.json','w'),indent=1); print(json.dumps(res,indent=1))
PY
cp /proc/loadavg $d/load-after; cp /proc/pressure/cpu $d/psi-after
