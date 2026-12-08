#!/usr/bin/python3 -I
# usage: sampler.py out.csv seconds  -- 1 s samples of prexu+WebKit CPU% (of one core), RSS MB, GPU sm %, NVDEC %
import os,sys,time,subprocess
out,secs=sys.argv[1],int(sys.argv[2])
def pids():
    r=[]
    for p in os.listdir("/proc"):
        if not p.isdigit(): continue
        try:
            if os.stat("/proc/"+p).st_uid!=os.getuid(): continue
            c=open("/proc/%s/comm"%p).read().strip()
            if c in("prexu","WebKitWebProces","WebKitNetworkPr"): r.append(p)
        except Exception: pass
    return r
def snap():
    t=0;rss=0
    for p in pids():
        try:
            f=open("/proc/%s/stat"%p).read().rsplit(")",1)[1].split()
            t+=int(f[11])+int(f[12])
            for l in open("/proc/%s/status"%p):
                if l.startswith("VmRSS"): rss+=int(l.split()[1])
        except Exception: pass
    return t,rss/1024
def gpu():
    try:
        o=subprocess.check_output(["nvidia-smi","--query-gpu=utilization.gpu,utilization.decoder","--format=csv,noheader,nounits"],text=True).split(",")
        return float(o[0]),float(o[1])
    except Exception: return -1,-1
hz=os.sysconf("SC_CLK_TCK")
f=open(out,"w"); f.write("t,cpu_pct,rss_mb,gpu_sm,nvdec\n")
t0,_=snap(); s0=time.time(); prev=(t0,s0)
for i in range(secs):
    time.sleep(max(0,s0+i+1-time.time()))
    t,rss=snap(); now=time.time()
    cpu=(t-prev[0])/hz/(now-prev[1])*100; prev=(t,now)
    g=gpu(); f.write("%d,%.1f,%.0f,%s,%s\n"%(i+1,cpu,rss,g[0],g[1])); f.flush()
