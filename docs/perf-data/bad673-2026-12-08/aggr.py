#!/usr/bin/python3 -I
# usage: aggr.py scenario rep csv log  -> one line of key=value
import sys,re,statistics as S
sc,rep,csv,log=sys.argv[1:5]
rows=[l.strip().split(",") for l in open(csv)][1:]
cpu=[float(r[1]) for r in rows]; rss=[float(r[2]) for r in rows]; sm=[float(r[3]) for r in rows]; nv=[float(r[4]) for r in rows]
st=[l for l in open(log,errors="replace") if "[player:stats]" in l]
def g(l,k):
    m=re.search(r"\b"+k+r"=(\S+)",l); return m.group(1) if m else None
def med(k):
    v=[float(g(l,k)) for l in st if g(l,k) not in(None,"n/a")]
    return round(S.median(v),2) if v else "NA"
hw=sorted(set(re.findall(r"hwdec-current=([a-z0-9-]+)",open(log,errors="replace").read())))
last=st[-1] if st else ""
print("scenario=%s rep=%s n=%d cpu_avg=%.1f cpu_peak=%.1f rss_avg=%.0f rss_peak=%.0f gpu_sm_avg=%.1f nvdec_avg=%.1f hwdec=%s stat_windows=%d render_p50=%s render_p95=%s interval_p50=%s interval_p95=%s drop=%s dec_drop=%s vo_delayed=%s"%(sc,rep,len(rows),S.mean(cpu),max(cpu),S.mean(rss),max(rss),S.mean(sm),S.mean(nv),"+".join(hw) or "MISSING",len(st),med("render-ms-p50"),med("render-ms-p95"),med("frame-interval-ms-p50"),med("frame-interval-ms-p95"),g(last,"file-frame-drop-total"),g(last,"file-decoder-frame-drop-total"),g(last,"file-vo-delayed-frame-total")))
