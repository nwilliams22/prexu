#!/bin/bash
# usage: batch.sh "<scenarios>" "<reps>"  -- round-robin, each run gated on gpu-test-busy=free before and after
SCS=$1; REPS=$2; B=$HOME/bad673; : >> $B/batch.log
for rep in $REPS; do for sc in $SCS; do
  [ -f $B/ev/$sc-$rep/result.txt ] && continue
  until gpu-test-busy | grep -q ^free; do sleep 30; done
  pre=$(gpu-test-busy)
  echo "$(date +%T) start $sc-$rep pre=[$pre]" >> $B/batch.log
  timeout 240 gpu-input-session 1920x1080 -- $B/run.sh $sc $rep > $B/ev/$sc-$rep.out 2>&1
  pkill -u prexu-gpu -x prexu 2>/dev/null; sleep 5
  post=$(gpu-test-busy)
  echo "$(date +%T) end $sc-$rep post=[$post] $(cat $B/ev/$sc-$rep/result.txt 2>/dev/null)" >> $B/batch.log
  echo "pre=[$pre] post=[$post]" > $B/ev/$sc-$rep/gate.txt 2>/dev/null
done; done
echo ALLDONE >> $B/batch.log
