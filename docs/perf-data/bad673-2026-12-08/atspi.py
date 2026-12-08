#!/usr/bin/python3
"""Tiny AT-SPI helper for driving Prexu in the hidden lab session.
usage: atspi.py dump            -> print role|name of every node in the Prexu app
       atspi.py click <name-re> [role-re] -> doAction(0)/grab focus on first match; exit 1 if none
       atspi.py has <name-re> [role-re]   -> exit 0 if a match exists
"""
import re, sys, gi
gi.require_version("Atspi", "2.0")
from gi.repository import Atspi

def apps():
    d = Atspi.get_desktop(0)
    for i in range(d.get_child_count()):
        a = d.get_child_at_index(i)
        if a is None: continue
        n = (a.get_name() or "").lower()
        if "prexu" in n or "webkit" in n: yield a

def walk(node, depth=0, limit=40):
    if node is None or depth > limit: return
    yield depth, node
    try: c = node.get_child_count()
    except Exception: return
    for i in range(c):
        try: ch = node.get_child_at_index(i)
        except Exception: continue
        yield from walk(ch, depth + 1, limit)

def find(name_re, role_re=None):
    nr = re.compile(name_re, re.I); rr = re.compile(role_re, re.I) if role_re else None
    for a in apps():
        for _, n in walk(a):
            try: name = n.get_name() or ""; role = n.get_role_name() or ""
            except Exception: continue
            if nr.search(name) and (rr is None or rr.search(role)):
                yield n

cmd = sys.argv[1]
if cmd == "dump":
    for a in apps():
        for d, n in walk(a):
            try: print("  " * d + f"{n.get_role_name()}|{n.get_name()}")
            except Exception: pass
elif cmd == "focus":
    for n in find(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None):
        c = n.get_component_iface()
        if c is not None and c.grab_focus(): print("focused", n.get_name()); sys.exit(0)
    sys.exit(1)
elif cmd in ("click", "has"):
    for n in find(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None):
        if cmd == "has": sys.exit(0)
        act = n.get_action_iface() if hasattr(n, "get_action_iface") else None
        try:
            if act is not None and act.get_n_actions() > 0:
                act.do_action(0); print("action", n.get_role_name(), n.get_name()); sys.exit(0)
        except Exception as e: print("action failed", e)
        comp = n.get_component_iface()
        if comp is not None:
            comp.grab_focus(); print("focused", n.get_name()); sys.exit(0)
    sys.exit(1)
