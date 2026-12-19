#!/usr/bin/python3
"""Observable portal on an isolated session bus; launches the real test app.
No media, account data or app output is recorded. Requests follow D-Bus owner
lifetime, including abrupt client death. Used only by PREXU_JOURNEY_WAKE.
"""
import json
import os
import subprocess
import sys
import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

DBusGMainLoop(set_as_default=True)
bus = dbus.SessionBus()
name = dbus.service.BusName('org.freedesktop.portal.Desktop', bus)
report, app = sys.argv[1:3]
requests = {}
events = []
serial = 0

def save(action):
    events.append({'action': action, 'active': len(requests)})
    tmp = report + '.tmp'
    with open(tmp, 'w') as f:
        json.dump({'active': len(requests), 'events': events}, f)
    os.replace(tmp, report)

class Request(dbus.service.Object):
    def __init__(self, path, owner):
        super().__init__(bus, path)
        self.path, self.owner = path, owner

    def close(self, reason):
        requests.pop(self.path, None)
        self.remove_from_connection()
        save(reason)

    @dbus.service.method('org.freedesktop.portal.Request', in_signature='', out_signature='')
    def Close(self):
        self.close('close')

class Portal(dbus.service.Object):
    @dbus.service.method('org.freedesktop.portal.Inhibit', in_signature='sua{sv}', out_signature='o', sender_keyword='sender')
    def Inhibit(self, window, flags, options, sender=None):
        global serial
        if int(flags) != 12 or str(options.get('reason')) != 'Prexu video playback':
            raise dbus.exceptions.DBusException('Expected idle+suspend playback request')
        serial += 1
        path = '/org/freedesktop/portal/desktop/request/prexu/' + str(serial)
        requests[path] = Request(path, sender)
        save('acquire-idle-suspend')
        return dbus.ObjectPath(path)

portal = Portal(bus, '/org/freedesktop/portal/desktop')
def owner_changed(owner, old, new):
    if old and not new:
        for request in list(requests.values()):
            if request.owner == owner:
                request.close('disconnect')
bus.add_signal_receiver(owner_changed, signal_name='NameOwnerChanged', dbus_interface='org.freedesktop.DBus')
save('ready')
process = subprocess.Popen([app, *sys.argv[3:]])
loop = GLib.MainLoop()
def check():
    if process.poll() is None:
        return True
    # Give NameOwnerChanged delivery a turn before recording the exit verdict.
    def done():
        save('app-exit')
        loop.quit()
        return False
    GLib.timeout_add(500, done)
    return False
GLib.timeout_add(100, check)
try:
    loop.run()
finally:
    if process.poll() is None:
        process.terminate()
        process.wait(timeout=5)
