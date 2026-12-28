//! The agent's system prompt and per-turn context, ported from the TS host
//! for the agent loop's move into the engine daemon (PF14).
//!
//! - `prompt`: `buildSystemPrompt` (packages/core/src/agent/prompt.ts).
//! - `assemble`: `assembleContext` and `renderContextBlock`
//!   (packages/core/src/context/assembler.ts), the one place a turn's context
//!   gets its provenance records and token counts.
//! - `gather`: what feeds them from disk, from packages/host: guideline files
//!   in the workspace roots, attached files, and memory notes.
//! - `frame`: the memory notes a chat's system prompt keeps, taken once so
//!   the prompt's prefix stays byte-stable, and what changed since.
//! - `recall`: which notes a chat gets: a small core in the system prompt,
//!   the rest searched (bm25) for the message that needs them.
//! - `rules`: rule folders and subfolder guides beyond the root files, with
//!   an index for the ones that load on demand (`Session.guidance`).
//!
//! Connector fetches and workspace-index search stay in the TS host until the
//! loop moves; they arrive here as ready snippets.
//!
//! Output must equal the TS host's exactly (the prompt is the model's input,
//! the bundle is what the Context Inspector shows), so strings follow
//! JavaScript's rules through `nekko-js`, and `tests/golden.rs` holds the port
//! to outputs the TS functions wrote.

pub mod assemble;
pub mod frame;
pub mod gather;
pub mod hybrid;
pub mod nodepath;
pub mod prompt;
pub mod recall;
pub mod rules;

pub use assemble::{AssembleInput, Bundle, Item, assemble, render_block};
pub use frame::{MemoryFrame, mark_shown, memory_frame, render_memory_changes};
pub use gather::{
    Guideline, MemoryScope, attachment_kind, collect_attached, collect_guidelines, forget_memory, in_scope,
    list_memory, memory_notes, parse_memory,
};
pub use prompt::{
    CHOICES_RULE, DESIGN_RULES, PromptContext, PromptProfile, SECURE_RUN_RULE, SIMULATOR_RULE, TECHNICAL_DIAGRAM_RULE,
    Workspace, build_system_prompt, intro,
};
pub use recall::{MemoryIndex, core_notes, render_recalled};
pub use rules::{Guidance, ProjectGuidance, collect_rules, project_guidance};
