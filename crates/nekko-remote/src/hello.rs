//! The HELLO handshake and the random material (`packages/shared/src/remote.ts`).

use serde_json::{Map, Value, json};

/// How long a pairing code stays valid (`PAIRING_TTL_MS`).
pub const PAIRING_TTL_MS: f64 = 10.0 * 60.0 * 1000.0;

/// No 0/O/1/I/L, so a code survives being read aloud.
const CODE_ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/// `crypto.getRandomValues`: fill a buffer. Tests pass a deterministic one.
pub type Random = std::sync::Arc<dyn Fn(&mut [u8]) + Send + Sync>;

/// The OS random source.
pub fn os_random() -> Random {
    std::sync::Arc::new(|buf: &mut [u8]| {
        // A failing OS random source leaves no safe fallback for a secret.
        getrandom::fill(buf).expect("the OS random source is available");
    })
}

/// `PairingGrant`.
#[derive(Clone, Debug, PartialEq)]
pub struct Grant {
    pub code: String,
    pub expires_at: f64,
    /// Minted for a computer (`remote:pairComputer`), so the device it enrolls
    /// gets the computer class. A phone can't use it, nor a computer a phone's.
    pub computer: bool,
    /// The route the owner chose for the device this code pairs (decision
    /// 0116): `cloud` or `direct`; `None` leaves it as it is (`auto` for a new one).
    pub route: Option<String>,
}

impl Grant {
    pub fn value(&self) -> Value {
        json!({ "code": self.code, "expiresAt": nekko_num(self.expires_at) })
    }
}

/// A number as JSON holds it, integral values without a fraction (as
/// `JSON.stringify` prints them).
pub fn nekko_num(n: f64) -> Value {
    if n.fract() == 0.0 && n.abs() < 9.007_199_254_740_992e15 {
        json!(n as i64)
    } else {
        serde_json::Number::from_f64(n).map_or(Value::Null, Value::Number)
    }
}

/// `newPairingCode(len)`.
pub fn new_pairing_code(random: &Random, len: usize) -> String {
    let mut bytes = vec![0u8; len];
    random(&mut bytes);
    bytes.iter().map(|b| CODE_ALPHABET[*b as usize % CODE_ALPHABET.len()] as char).collect()
}

/// `newRoomCode()`: 8 random bytes as hex.
pub fn new_room_code(random: &Random) -> String {
    hex_bytes(random, 8)
}

/// `newRoomSecret()`: 16 random bytes as hex.
pub fn new_room_secret(random: &Random) -> String {
    hex_bytes(random, 16)
}

fn hex_bytes(random: &Random, n: usize) -> String {
    let mut bytes = vec![0u8; n];
    random(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The `platform` a desktop's HELLO names when it pairs with a computer.
pub const COMPUTER_PLATFORM: &str = "computer";

/// `normalizePlatform`.
pub fn normalize_platform(p: Option<&str>) -> &'static str {
    match p.unwrap_or("").to_lowercase().as_str() {
        "ios" => "ios",
        "android" => "android",
        "web" => "web",
        COMPUTER_PLATFORM => COMPUTER_PLATFORM,
        _ => "unknown",
    }
}

/// `defaultDeviceName`.
pub fn default_device_name(p: Option<&str>) -> &'static str {
    match normalize_platform(p) {
        "ios" => "iPhone",
        "android" => "Android phone",
        "web" => "Browser",
        COMPUTER_PLATFORM => "Computer",
        _ => "Device",
    }
}

/// `HelloVerdict`.
#[derive(Clone, Debug, PartialEq)]
pub enum Verdict {
    Welcome { device: Value, enrolled: bool },
    Deny { reason: &'static str },
}

impl Verdict {
    /// As the TS object prints.
    pub fn value(&self) -> Value {
        match self {
            Verdict::Welcome { device, enrolled } => {
                json!({ "action": "welcome", "device": device, "enrolled": enrolled })
            }
            Verdict::Deny { reason } => json!({ "action": "deny", "reason": reason }),
        }
    }

    /// The sealed reply to the device (`RemoteHelloReply`).
    pub fn reply(&self) -> Value {
        match self {
            Verdict::Welcome { device, .. } => json!({ "type": "welcome", "device": device }),
            Verdict::Deny { reason } => json!({ "type": "denied", "reason": reason }),
        }
    }
}

fn truthy(v: Option<&Value>) -> bool {
    nekko_js::truthy(v)
}

/// `verifyHello(devices, hello, pairing, now)`.
pub fn verify_hello(devices: &[Value], hello: &Value, pairing: Option<&Grant>, now: f64) -> Verdict {
    let Some(h) = hello.as_object() else { return Verdict::Deny { reason: "invalid" } };
    let device_id = match (h.get("type").and_then(Value::as_str), h.get("deviceId").and_then(Value::as_str)) {
        (Some("hello"), Some(id)) if !nekko_js::trim(id).is_empty() => id,
        _ => return Verdict::Deny { reason: "invalid" },
    };
    let known = devices.iter().find(|d| d.get("id").and_then(Value::as_str) == Some(device_id));
    if let Some(known) = known
        && !truthy(known.get("revoked"))
    {
        // `{ ...known, lastSeenAt: now }`.
        let mut device = known.as_object().cloned().unwrap_or_default();
        device.insert("lastSeenAt".into(), nekko_num(now));
        return Verdict::Welcome { device: Value::Object(device), enrolled: false };
    }
    // A revoked device with no code is told it was removed; one that brings a
    // code is pairing again and is checked exactly like a new device.
    if !truthy(h.get("pair")) {
        return Verdict::Deny { reason: if known.is_some() { "revoked" } else { "unknown-device" } };
    }
    let code_ok = pairing.is_some_and(|g| h.get("pair").and_then(Value::as_str) == Some(&g.code) && g.expires_at > now);
    if !code_ok {
        return Verdict::Deny { reason: "bad-code" };
    }
    let platform = h.get("platform").and_then(Value::as_str);
    let name = h.get("name").and_then(Value::as_str).unwrap_or("");
    let name = cut16(nekko_js::trim(name), 60);
    let mut device = Map::new();
    device.insert("id".into(), json!(device_id));
    device.insert("name".into(), json!(if name.is_empty() { default_device_name(platform) } else { name }));
    device.insert("platform".into(), json!(normalize_platform(platform)));
    device.insert("createdAt".into(), nekko_num(now));
    device.insert("lastSeenAt".into(), nekko_num(now));
    Verdict::Welcome { device: Value::Object(device), enrolled: true }
}

/// `s.slice(0, n)` in UTF-16 units, except that a surrogate pair cut in half
/// is dropped whole (a Rust string cannot hold the lone half JavaScript keeps).
pub fn cut16(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        units += c.len_utf16();
        if units > n {
            return &s[..i];
        }
    }
    s
}

/// The phone protocol version this computer speaks, sent in the welcome
/// (`REMOTE_PROTOCOL_VERSION` in packages/shared/src/remote.ts). 4 is the
/// first with relay replay protection, 5 signs
/// every HELLO with the phone's device key, 6 authenticates the computer and
/// gives every connection its own key ([`SESSION_PROTOCOL`]).
pub const PROTOCOL_VERSION: u64 = 6;

/// What this computer can do that an earlier one of the same protocol can't,
/// sent in the welcome so a device needn't try it to find out. `session:page`:
/// a chat read a page at a time by a phone or a computer (#3439).
/// [`SEND_ROUTE`]: a computer's `chat:send` may say how Auto picked its model.
pub const FEATURES: &[&str] = &["session:page", SEND_ROUTE];

/// A version without this refuses the whole prompt when it carries `route`.
pub const SEND_ROUTE: &str = "chat:send.route";

/// The first protocol a computer serves (decision 0041): anything older is
/// refused with `update-required`.
pub const SESSION_PROTOCOL: u64 = 6;

/// The first line of the text a HELLO signs: bumped if its shape ever changes.
pub const HELLO_KEY_VERSION: &str = "nekko-hello-v2";

/// The first line of the text a computer signs in its challenge.
pub const HOST_KEY_VERSION: &str = "nekko-host-v1";

/// The first line of a connection key's HKDF info.
pub const SESSION_KEY_VERSION: &str = "nekko-session-v1";

/// What a HELLO signs with the device key, ECDSA P-256 SHA-256: the version,
/// deviceId, room, challenge and both ephemeral keys, joined by `\n`. The keys
/// bind it to this one key exchange, so a device tricked into answering a
/// challenge relayed from elsewhere signed nothing the relayer can use.
pub fn hello_text(device_id: &str, room: &str, challenge: &str, host_eph: &str, client_eph: &str) -> String {
    format!("{HELLO_KEY_VERSION}\n{device_id}\n{room}\n{challenge}\n{host_eph}\n{client_eph}")
}

/// What a computer signs with its host key in a challenge: the version, room,
/// challenge and its ephemeral key. Only the holder of the host key can start
/// an exchange a device will finish.
pub fn host_text(room: &str, challenge: &str, host_eph: &str) -> String {
    format!("{HOST_KEY_VERSION}\n{room}\n{challenge}\n{host_eph}")
}

/// The HKDF info of a connection's key.
pub fn session_info(room: &str, challenge: &str, host_eph: &str, client_eph: &str) -> String {
    format!("{SESSION_KEY_VERSION}\n{room}\n{challenge}\n{host_eph}\n{client_eph}")
}

/// The HELLO's device key check, before [`verify_hello`]. `known` is the
/// device's record when it is paired and not revoked; `code_ok` says the HELLO
/// brings the live pairing code.
///
/// - Bringing the live code: the HELLO must carry `helloKey` (X9.63 P-256,
///   base64) and a signature with it; that key is the one to keep
///   (`Ok(Some(key))`). This is how a device enrolls, or enrolls again.
/// - Otherwise a known device must sign with the key it enrolled with. One
///   without a key (paired before device keys) or whose signature does not
///   verify (a reinstalled app) is told to pair again (`bad-key`).
/// - An unknown device without the code is left to [`verify_hello`], which
///   refuses it.
pub fn check_hello_key(
    known: Option<&Value>,
    hello: &Value,
    room: &str,
    code_ok: bool,
) -> Result<Option<String>, &'static str> {
    let text = |k: &str| hello.get(k).and_then(Value::as_str);
    let (Some(device_id), Some(challenge)) = (text("deviceId"), text("challenge")) else { return Err("invalid") };
    // Put there by the agent from the exchange it ran, never the device's say-so.
    let (Some(host_eph), Some(client_eph)) = (text("hostEph"), text("clientEph")) else { return Err("invalid") };
    let signed = hello_text(device_id, room, challenge, host_eph, client_eph);
    let sig = text("sig").and_then(crate::proof::b64).filter(|s| s.len() == 64);
    let verifies = |key_text: &str| {
        let key = crate::proof::parse_key(key_text);
        matches!((&key, &sig), (Some(k), Some(s)) if crate::proof::verify(k, &signed, s))
    };
    if code_ok && truthy(hello.get("pair")) {
        let offered = text("helloKey").ok_or("invalid")?;
        return if verifies(offered) { Ok(Some(offered.to_string())) } else { Err("invalid") };
    }
    let Some(known) = known else { return Ok(None) };
    match known.get("helloKey").and_then(Value::as_str) {
        Some(stored) if verifies(stored) => Ok(None),
        _ => Err("bad-key"),
    }
}
