//! Fleet connections between computers of the same account (decision 0102),
//! wired between Nekko Cloud (`nekko_cloud::fleet_link`) and remote access
//! (`nekko_remote::fleet`):
//!
//! - this computer's gate: a fleet HELLO is checked against the account's
//!   current keys, its record and the org sharing switch;
//! - the connecting side's signer: every HELLO to another computer of the
//!   account carries a proof sealed under the account keyring;
//! - the connect block this computer publishes while remote access is on;
//! - a watch that cuts off fleet devices, and drops this desktop's own fleet
//!   links, as soon as the account no longer allows them.

use crate::computers::Computers;
use crate::hub::Hub;
use crate::remote::Remote;
use nekko_cloud::{Cloud, ConnectInfo, FleetAdmitted, HelloBinding};
use nekko_remote::fleet::{Admitted, Binding, FleetGate, FleetSigner};
use serde_json::Value;
use std::sync::Arc;
use std::time::Duration;

/// How often fleet connections are checked again with nothing else happening.
const RECHECK_EVERY: Duration = Duration::from_secs(15);

fn hello_binding(b: &Binding) -> HelloBinding<'_> {
    HelloBinding {
        room: &b.room,
        challenge: &b.challenge,
        host_eph: &b.host_eph,
        client_eph: &b.client_eph,
        hello_key: &b.hello_key,
    }
}

/// This computer's gate: Nekko Cloud's local check.
pub struct CloudGate(pub Arc<Cloud>);

impl FleetGate for CloudGate {
    fn admit(&self, fleet: &Value, b: &Binding) -> Result<Admitted, &'static str> {
        let a = self.0.fleet_admit(fleet, &hello_binding(b))?;
        Ok(Admitted { device_id: a.device_id, org_id: a.org_id, key_id: a.key_id, name: a.name })
    }

    fn still(&self, a: &Admitted) -> bool {
        self.0.fleet_still(&FleetAdmitted {
            device_id: a.device_id.clone(),
            org_id: a.org_id.clone(),
            key_id: a.key_id,
            name: a.name.clone(),
        })
    }
}

/// Nekko Cloud Relay tickets for a relay room, from this computer's Nekko Cloud
/// account (decision 0116). A Free account is told it needs Pro.
pub fn relay_tickets(cloud: Arc<Cloud>) -> crate::remote::RelayTickets {
    Arc::new(move |room: String| {
        let cloud = cloud.clone();
        let access: nekko_remote::Access = Arc::new(move |refused: Option<String>| {
            let (cloud, room) = (cloud.clone(), room.clone());
            Box::pin(async move {
                if let Some(t) = refused {
                    cloud.refused_relay_ticket("agent", Some(&room), &t);
                }

                let (ticket, renew_after) = cloud.relay_ticket("agent", Some(&room)).await?;
                Ok(nekko_remote::AccessTicket { ticket, renew_after })
            })
        });
        access
    })
}

/// The signer for links to computers of this account found in `org_id`.
pub fn signer(cloud: Arc<Cloud>, org_id: String) -> FleetSigner {
    Arc::new(move |b: &Binding| cloud.fleet_hello(&org_id, &hello_binding(b)))
}

/// What this computer puts in its descriptor's connect block: its relay agent,
/// while remote access is on.
pub fn connect_info(remote: &Remote, desktop: Option<&crate::desktop::Desktop>) -> Option<ConnectInfo> {
    let p = remote.pairing();
    let text = |k: &str| p.get(k).and_then(Value::as_str).filter(|v| !v.is_empty()).map(str::to_string);
    ConnectInfo::new(with_lan(vec![text("relayUrl")?], desktop), text("room")?, text("key")?, text("hostKey")?)
}

/// What this computer's `reach` record holds (decision 0128): every relay its
/// room is on, while remote access is on and account devices are let in.
pub fn reach_info(remote: &Remote, desktop: Option<&crate::desktop::Desktop>) -> Option<ConnectInfo> {
    let (routes, room, secret, host_key) = remote.reach()?;
    ConnectInfo::new(with_lan(routes, desktop), room, secret, host_key)
}

fn with_lan(mut routes: Vec<String>, desktop: Option<&crate::desktop::Desktop>) -> Vec<String> {
    // Preserve the configured fallbacks even when several interfaces bind.
    // Readers rank LAN ahead of those fallbacks when dialing.
    if let Some(d) = desktop {
        routes.extend(d.local_relay().lan_aliases(&routes));
    }
    routes
}

/// Install this computer's gate and keep its fleet connections honest: on every
/// account change and on a timer, cut off devices the account no longer allows,
/// hold Nekko Cloud Relay where the plan includes it, and keep the `reach`
/// record current. Remote access is this computer's, so `cloud` is the legacy
/// profile's account (profile_cloud.rs).
pub fn start_remote(remote: Arc<Remote>, cloud: Arc<Cloud>, hub: &Hub) {
    remote.set_fleet_gate(Arc::new(CloudGate(cloud.clone())));
    remote.set_relay_tickets(relay_tickets(cloud.clone()));
    let mut events = hub.subscribe();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(RECHECK_EVERY);
        loop {
            if !next_check(&mut tick, &mut events).await {
                return;
            }
            let r = remote.clone();
            // The vault may be the OS key store: off the async workers.
            let cut = tokio::task::spawn_blocking(move || r.recheck_fleet()).await.unwrap_or_default();
            for id in cut {
                crate::logs::note(&format!("nekkod: cut off fleet connection {id}: the account no longer allows it"));
            }
            // The Pro default (decision 0116): a phone of the account reaches this
            // computer through Nekko Cloud Relay without Tailscale or a new pairing.
            let (r, c) = (remote.clone(), cloud.clone());
            if tokio::task::spawn_blocking(move || r.hold_cloud_relay(c.relay_included())).await.unwrap_or(false) {
                crate::logs::note("nekkod: remote access also through Nekko Cloud Relay (included on this plan)");
            }
            // Decision 0128: the account's devices learn a changed route, room or switch within seconds.
            let c = cloud.clone();
            let _ = tokio::task::spawn_blocking(move || c.publish_reach_soon()).await;
        }
    });
}

/// Keep one profile's connected computers in step with its own account
/// (decision 0131): drop its fleet links once it is signed out or locked, and
/// link the account's other computers with no pairing (#3795).
pub fn start_computers(computers: Arc<Computers>, cloud: Arc<Cloud>, hub: &Hub) {
    computers.set_cloud(cloud.clone());
    let mut events = hub.subscribe();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(RECHECK_EVERY);
        loop {
            if !next_check(&mut tick, &mut events).await {
                return;
            }
            computers.drop_fleet_unless_ready().await;
            // #3795: the account's other computers, with no pairing, as a phone finds them.
            if cloud.reach_read_due()
                && let Err(err) = cloud.read_reach().await
            {
                crate::logs::note(&format!("nekkod: couldn't read how this account's computers are reached: {err}"));
            }
            computers.sync_account(cloud.account_computers()).await;
        }
    });
}

/// Wait for the next check: the timer, or a Nekko Cloud status change. False once the hub is gone.
async fn next_check(
    tick: &mut tokio::time::Interval,
    events: &mut tokio::sync::broadcast::Receiver<crate::hub::Event>,
) -> bool {
    loop {
        tokio::select! {
            _ = tick.tick() => return true,
            ev = events.recv() => match ev {
                Ok(ev) if ev.text.starts_with(&format!(r#"{{"channel":"{}""#, nekko_cloud::EVENT)) => return true,
                Ok(_) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => return true,
                Err(_) => return false,
            },
        }
    }
}
