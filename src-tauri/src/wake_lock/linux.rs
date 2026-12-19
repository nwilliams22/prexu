use glib::variant::{ObjectPath, ToVariant};
use gtk::gio;
use std::collections::HashMap;

const PORTAL: &str = "org.freedesktop.portal.Desktop";
const ROOT: &str = "/org/freedesktop/portal/desktop";

pub struct Guard {
    connection: gio::DBusConnection,
    handle: String,
}
impl Guard {
    pub fn acquire() -> Result<Self, String> {
        let address =
            gio::dbus_address_get_for_bus_sync(gio::BusType::Session, gio::Cancellable::NONE)
                .map_err(|e| e.to_string())?;
        // Private connection: disconnect releases our request even if Close
        // fails. Never close GTK's shared session-bus connection.
        let connection = gio::DBusConnection::for_address_sync(
            &address,
            gio::DBusConnectionFlags::AUTHENTICATION_CLIENT
                | gio::DBusConnectionFlags::MESSAGE_BUS_CONNECTION,
            None,
            gio::Cancellable::NONE,
        )
        .map_err(|e| e.to_string())?;
        connection.set_exit_on_close(false);
        let options = HashMap::from([("reason", "Prexu video playback".to_variant())]);
        let result = connection.call_sync(
            Some(PORTAL),
            ROOT,
            "org.freedesktop.portal.Inhibit",
            "Inhibit",
            Some(&("", 12u32, options).to_variant()),
            None,
            gio::DBusCallFlags::NONE,
            1000,
            gio::Cancellable::NONE,
        );
        match result.and_then(|v| {
            v.get::<(ObjectPath,)>().ok_or_else(|| {
                glib::Error::new(gio::IOErrorEnum::InvalidData, "invalid inhibition handle")
            })
        }) {
            Ok((handle,)) => Ok(Self {
                connection,
                handle: handle.as_str().into(),
            }),
            Err(e) => {
                let _ = connection.close_sync(gio::Cancellable::NONE);
                Err(e.to_string())
            }
        }
    }
}
impl Drop for Guard {
    fn drop(&mut self) {
        if let Err(e) = self.connection.call_sync(
            Some(PORTAL),
            &self.handle,
            "org.freedesktop.portal.Request",
            "Close",
            None,
            None,
            gio::DBusCallFlags::NONE,
            1000,
            gio::Cancellable::NONE,
        ) {
            log::debug!("[player:wake] portal Close failed; disconnecting: {e}");
        }
        let _ = self.connection.close_sync(gio::Cancellable::NONE);
    }
}
