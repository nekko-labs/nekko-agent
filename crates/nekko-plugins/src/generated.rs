//! The published JSON Schema and the TypeScript types, both built from the
//! lists and patterns the reader uses, so the three can't drift.
//! `tests/generated.rs` keeps the committed copies current.

use crate::checks::{HOST_PATTERN, ID_PATTERN, PART_ID_PATTERN, PATH_PATTERN, SEMVER_PATTERN};
use crate::manifest::{
    CONTRIBUTIONS, HOOK_EVENTS, HOOK_STDIN, LAYOUT_ARRANGEMENTS, LEVELS, Level, MAX_STATUS_ITEMS, PERMISSIONS,
    PLATFORMS, SHIPPED_LANGUAGES, THEME_SHAPES, THEME_TOKENS,
};
use crate::surfaces::{KINDS, MONITOR_SLOTS, OFFICIAL, PANEL_SLOTS, SLOTS, STATUS_ITEM_SLOTS};
use serde_json::{Value, json};

/// Where the committed schema lives, from the repository root.
pub const SCHEMA_PATH: &str = "packages/shared/schemas/nekko-package-2.json";
/// Where the committed TypeScript types live, from the repository root.
pub const TYPESCRIPT_PATH: &str = "packages/shared/src/nekko-plugin.generated.ts";

fn object(required: &[&str], properties: Value) -> Value {
    json!({ "type": "object", "additionalProperties": false, "required": required, "properties": properties })
}

fn list_of(item: Value) -> Value {
    json!({ "type": "array", "maxItems": 200, "items": item })
}

fn label() -> Value {
    json!({ "type": "string", "minLength": 1, "maxLength": 200 })
}

/// The JSON Schema for `nekko.json`, format 2. It describes the manifest for
/// authors and editors; the Rust reader is what Nekko trusts, and it also
/// checks what a schema can't (the level, unique ids, connectors' addresses).
pub fn schema() -> Value {
    let level_of = |key: &str| {
        CONTRIBUTIONS
            .iter()
            .find(|(k, _)| *k == key)
            .and_then(|(_, p)| p.level())
            .map_or("per connector: a remote one is Mod, a local one Full access", Level::name)
    };
    let described = |v: Value, key: &str| {
        let mut v = v;
        v["description"] = json!(format!("Level: {}.", level_of(key)));
        v
    };
    let surface = |slots: &[&str]| {
        object(
            &["id", "label", "slots", "entry"],
            json!({
                "id": { "$ref": "#/$defs/partId" },
                "label": label(),
                "slots": { "type": "array", "minItems": 1, "items": { "enum": slots } },
                "entry": { "$ref": "#/$defs/path" }
            }),
        )
    };
    let colour = json!({ "type": "string", "pattern": "^#[0-9a-fA-F]{6}$" });
    let mut theme_props = json!({
        "id": { "$ref": "#/$defs/partId" },
        "label": label(),
        "mode": { "enum": ["light", "dark"] },
        "accent": colour.clone(),
        "accent2": colour.clone(),
        "swatch": { "type": "array", "minItems": 1, "maxItems": 4, "items": colour.clone() }
    });
    for t in THEME_TOKENS {
        theme_props[*t] = colour.clone();
    }
    for (key, allowed) in THEME_SHAPES {
        theme_props[*key] = json!({ "enum": allowed });
    }
    let theme = object(&["id", "label", "mode", "accent", "accent2"], theme_props);
    let mut few_status_items = list_of(surface(STATUS_ITEM_SLOTS));
    few_status_items["maxItems"] = json!(MAX_STATUS_ITEMS);
    let contributes = object(
        &[],
        json!({
            "themes": described(list_of(theme), "themes"),
            "pieces": described(json!({
                "type": "object",
                "maxProperties": 200,
                "propertyNames": { "$ref": "#/$defs/partId" },
                "additionalProperties": { "type": "boolean" }
            }), "pieces"),
            "savedPrompts": described(list_of(object(&["id", "label", "text"], json!({
                "id": { "$ref": "#/$defs/partId" },
                "label": label(),
                "text": { "type": "string", "minLength": 1, "maxLength": 10000 }
            }))), "savedPrompts"),
            "languages": described(list_of(object(&["id", "label", "file"], json!({
                "id": { "type": "string", "pattern": "^[a-z]{2,3}$", "not": { "enum": SHIPPED_LANGUAGES } },
                "label": label(),
                "file": { "$ref": "#/$defs/path" }
            }))), "languages"),
            "panels": described(list_of(surface(PANEL_SLOTS)), "panels"),
            "monitors": described(list_of(surface(MONITOR_SLOTS)), "monitors"),
            "statusItems": described(few_status_items, "statusItems"),
            "commands": described(list_of(object(&["id", "label"], json!({
                "id": { "$ref": "#/$defs/partId" },
                "label": label(),
                "shortcut": { "type": ["string", "null"], "minLength": 1, "maxLength": 40 }
            }))), "commands"),
            "settings": described(json!({ "oneOf": [{ "$ref": "#/$defs/path" }, { "type": "null" }] }), "settings"),
            "layouts": described(list_of(object(&["id", "label"], json!({
                "id": { "$ref": "#/$defs/partId" },
                "label": label(),
                "entry": { "$ref": "#/$defs/path" },
                "arrangement": { "enum": LAYOUT_ARRANGEMENTS }
            }))), "layouts"),
            "skills": described(list_of(object(&["path"], json!({ "path": { "$ref": "#/$defs/path" } }))), "skills"),
            "hooks": described(list_of(object(&["id", "event", "command"], json!({
                "id": { "$ref": "#/$defs/partId" },
                "event": { "enum": HOOK_EVENTS },
                "name": label(),
                "matcher": { "type": "string", "maxLength": 500 },
                "command": { "type": "string", "minLength": 1, "maxLength": 2000 },
                "timeoutMs": { "type": "integer", "minimum": 1, "maximum": 600000 },
                "stdin": { "enum": HOOK_STDIN }
            }))), "hooks"),
            "connectors": described(list_of(json!({
                "type": "object",
                "additionalProperties": false,
                "required": ["id", "name"],
                "properties": {
                    "id": { "$ref": "#/$defs/partId" },
                    "name": { "type": "string", "minLength": 1, "maxLength": 100 },
                    "command": { "type": "string", "minLength": 1, "maxLength": 2000 },
                    "args": { "type": "array", "maxItems": 100, "items": { "type": "string", "maxLength": 2000 } },
                    "url": { "type": "string", "maxLength": 2000, "pattern": "^https://" }
                },
                "oneOf": [{ "required": ["command"] }, { "required": ["url"] }]
            })), "connectors")
        }),
    );
    json!({
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": "https://nekkoagent.com/schemas/package-2.json",
        "title": "Nekko plugin manifest (nekko.json), format 2",
        "description": "The manifest at the root of a .nekko package. Every package is a plugin; its level (style, mod or full) is computed from what it contributes and its permissions, and the highest wins. Generated from crates/nekko-plugins. See spec/platform/plugins.md and decision 0157.",
        "type": "object",
        "additionalProperties": false,
        "required": ["format", "kind", "id", "name", "version"],
        "properties": {
            "$schema": { "type": "string" },
            "format": { "const": 2 },
            "kind": { "const": "plugin" },
            "id": { "type": "string", "maxLength": 128, "pattern": ID_PATTERN, "not": { "pattern": "^nekko\\." } },
            "name": { "type": "string", "minLength": 1, "maxLength": 100 },
            "version": { "type": "string", "maxLength": 64, "pattern": SEMVER_PATTERN },
            "description": { "type": "string", "maxLength": 10000 },
            "author": object(&["name"], json!({
                "name": { "type": "string", "minLength": 1, "maxLength": 200 },
                "url": { "type": "string", "maxLength": 500 }
            })),
            "license": { "type": "string", "maxLength": 100 },
            "engines": object(&[], json!({ "nekko-agent": { "type": "string", "maxLength": 100 } })),
            "platforms": { "type": "array", "minItems": 1, "items": { "enum": PLATFORMS }, "default": ["desktop"] },
            "level": {
                "enum": LEVELS.iter().map(|l| l.as_str()).collect::<Vec<_>>(),
                "description": "Optional. Nekko computes the level from the contents; a lower level than the contents need is refused, a higher one is kept."
            },
            "permissions": { "type": "array", "items": { "enum": PERMISSIONS }, "default": [] },
            "network": object(&["hosts"], json!({
                "hosts": { "type": "array", "items": { "type": "string", "pattern": HOST_PATTERN } }
            })),
            "contributes": contributes
        },
        "$defs": {
            "partId": { "type": "string", "pattern": PART_ID_PATTERN },
            "path": { "type": "string", "maxLength": 512, "pattern": PATH_PATTERN }
        }
    })
}

fn union(items: &[&str]) -> String {
    items.iter().map(|s| format!("'{s}'")).collect::<Vec<_>>().join(" | ")
}

/// The TypeScript types for a checked manifest, as the engine sends it over the RPC.
pub fn typescript() -> String {
    let levels: Vec<&str> = LEVELS.iter().map(|l| l.as_str()).collect();
    let layout_arrangements = union(LAYOUT_ARRANGEMENTS);
    let mut level_rows = String::new();
    for l in LEVELS {
        level_rows.push_str(&format!("  {}: {{ name: '{}', badge: '{}' }},\n", l.as_str(), l.name(), l.badge()));
    }
    let mut contribution_rows = String::new();
    for (key, placement) in CONTRIBUTIONS {
        let l = placement.level().map_or("null".to_string(), |l| format!("'{}'", l.as_str()));
        contribution_rows.push_str(&format!("  {key}: {l},\n"));
    }
    let mut ts = format!(
        "// Generated from crates/nekko-plugins (decision 0157). Do not edit by hand:\n\
// run `UPDATE_GOLDEN=1 cargo test -p nekko-plugins --test generated` after changing the crate.\n\
\n\
/** How much a plugin can do, lowest first. Computed by the engine from the contents. */\n\
export type PluginLevel = {levels};\n\
export type PluginPermission = {permissions};\n\
export type PluginPlatform = {platforms};\n\
export type PluginHookEvent = {hooks};\n\
\n\
export const PLUGIN_LEVELS: Record<PluginLevel, {{ name: string; badge: string }}> = {{\n{level_rows}}};\n\
\n\
/** The level each kind of contribution puts a plugin at; a connector's level depends on where it runs. */\n\
export const PLUGIN_CONTRIBUTION_LEVELS: Record<keyof PluginContributes, PluginLevel | null> = {{\n{contribution_rows}}};\n\
\n\
/** A theme preset; every colour is `#rrggbb`. Surface and ink colours are optional. */\n\
export interface PluginTheme {{ id: string; label: string; mode: 'light' | 'dark'; accent: string; accent2: string; swatch: string[]; paper?: string; surface?: string; surface2?: string; ink?: string; inkSoft?: string; inkFaint?: string; line?: string; font?: 'geist' | 'geist-mono'; corners?: 'round' | 'small' | 'square'; density?: 'comfortable' | 'compact'; panes?: 'floating' | 'flat'; arrangement?: 'editor' }}\n\
export interface PluginSurface {{ id: string; label: string; slots: string[]; entry: string }}\n\
export interface PluginCommand {{ id: string; label: string; shortcut: string | null }}\n\
export interface PluginLayout {{ id: string; label: string; entry?: string; arrangement?: {layout_arrangements} }}\n\
export interface PluginSavedPrompt {{ id: string; label: string; text: string }}\n\
/** A language of the app: `file` maps the app's English texts to it. */\n\
export interface PluginLanguage {{ id: string; label: string; file: string }}\n\
export interface PluginSkill {{ path: string }}\n\
export interface PluginHook {{ id: string; event: PluginHookEvent; name?: string; matcher?: string; command: string; timeoutMs?: number; stdin?: 'nekko' | 'claude-code' }}\n\
/** A local connector has `command` and runs a program; a remote one has an https `url`. */\n\
export interface PluginConnector {{ id: string; name: string; command?: string; args?: string[]; url?: string }}\n\
\n\
export interface PluginContributes {{\n\
  themes: PluginTheme[];\n\
  pieces: Record<string, boolean>;\n\
  savedPrompts: PluginSavedPrompt[];\n\
  languages: PluginLanguage[];\n\
  panels: PluginSurface[];\n\
  monitors: PluginSurface[];\n\
  statusItems: PluginSurface[];\n\
  commands: PluginCommand[];\n\
  settings: string | null;\n\
  layouts: PluginLayout[];\n\
  skills: PluginSkill[];\n\
  hooks: PluginHook[];\n\
  connectors: PluginConnector[];\n\
}}\n\
\n\
/** A manifest the engine has checked. `level` is computed, never taken from the author. */\n\
export interface PluginManifest {{\n\
  format: 2;\n\
  kind: 'plugin';\n\
  id: string;\n\
  name: string;\n\
  version: string;\n\
  description?: string;\n\
  author?: {{ name: string; url?: string }};\n\
  license?: string;\n\
  engines?: {{ 'nekko-agent'?: string }};\n\
  platforms: PluginPlatform[];\n\
  level: PluginLevel;\n\
  permissions: PluginPermission[];\n\
  network: {{ hosts: string[] }};\n\
  contributes: PluginContributes;\n\
}}\n",
        levels = union(&levels),
        permissions = union(PERMISSIONS),
        platforms = union(PLATFORMS),
        hooks = union(HOOK_EVENTS),
    );
    ts.push_str(&surfaces_typescript());
    ts
}

fn quoted(list: &[&str]) -> String {
    list.iter().map(|s| format!("'{}'", s.replace('\'', "\\'"))).collect::<Vec<_>>().join(", ")
}

/// The surface registry's official half, so the desktop can draw its rail and
/// views before the engine answers. Plugin surfaces come from `surfaces:list`.
fn surfaces_typescript() -> String {
    let slot_ids: Vec<&str> = SLOTS.iter().map(|(id, _)| *id).collect();
    let mut rows = String::new();
    for o in OFFICIAL {
        let hint = if o.hint.is_empty() { String::new() } else { format!(", hint: {}", quoted(&[o.hint])) };
        rows.push_str(&format!(
            "  {{ id: '{}', kind: '{}', label: {}{hint}, slots: [{}], platforms: [{}] }},\n",
            o.id,
            o.kind,
            quoted(&[o.label]),
            quoted(o.slots),
            quoted(o.platforms),
        ));
    }
    format!(
        "\n\
/** The named places a layout fills (the surface registry, #4332). */\n\
export type SurfaceSlot = {slots};\n\
export type SurfaceKind = {kinds};\n\
export const SURFACE_SLOTS: readonly SurfaceSlot[] = [{slot_list}];\n\
/** Where a plugin's panels, monitors and status bar items may go. */\n\
export const PLUGIN_PANEL_SLOTS: readonly SurfaceSlot[] = [{panel}];\n\
export const PLUGIN_MONITOR_SLOTS: readonly SurfaceSlot[] = [{monitor}];\n\
export const PLUGIN_STATUS_ITEM_SLOTS: readonly SurfaceSlot[] = [{status_item}];\n\
\n\
/** One surface: official ids are `<kind>.<name>`, a plugin's are `<plugin id>:<part>`. */\n\
export interface SurfaceEntry {{\n\
\x20\x20id: string;\n\
\x20\x20kind: SurfaceKind;\n\
\x20\x20label: string;\n\
\x20\x20hint?: string;\n\
\x20\x20/** Where it may sit; the first is where it goes unless moved. */\n\
\x20\x20slots: SurfaceSlot[];\n\
\x20\x20platforms: PluginPlatform[];\n\
\x20\x20/** The plugin it came from; absent for official surfaces. */\n\
\x20\x20from?: {{ plugin: string; name: string; version: string; level: PluginLevel; verified: boolean }};\n\
\x20\x20path?: string;\n\
\x20\x20/** A plugin panel's, monitor's, status bar item's or layout's page inside its package. */\n\
\x20\x20entry?: string;\n\
\x20\x20/** A layout that names one of Nekko's built-in arrangements instead of a page. */\n\
\x20\x20arrangement?: {layout_arrangements};\n\
}}\n\
\n\
export const OFFICIAL_SURFACES: readonly SurfaceEntry[] = [\n{rows}];\n",
        slots = union(&slot_ids),
        kinds = union(KINDS),
        slot_list = quoted(&slot_ids),
        panel = quoted(PANEL_SLOTS),
        monitor = quoted(MONITOR_SLOTS),
        status_item = quoted(STATUS_ITEM_SLOTS),
        layout_arrangements = union(LAYOUT_ARRANGEMENTS),
    )
}
