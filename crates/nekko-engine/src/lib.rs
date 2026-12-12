//! The engine's services for the daemon, ported from `packages/host/src/engine`
//! one at a time and held to the TS by golden sets the host writes.

pub mod acquire;
pub mod airllm;
pub mod basalt;
pub mod bloomery;
pub mod builds;
pub mod capacity;
pub mod catalog;
pub mod download;
pub mod drafters;
pub mod engines;
pub mod flyx;
pub mod folders;
pub mod gguf;
pub mod gpu_adapters;
pub mod install;
pub mod launch;
pub mod library;
pub mod load_check;
pub mod mlx;
pub mod placement;
pub mod probe;
pub mod run_options;
pub mod runtimes;
pub mod server;
pub mod uv;

use std::future::Future;
use std::pin::Pin;

pub type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;

/// A number as a JSON value: whole numbers stay integers, `NaN` is `null`;
/// `-0` stays a float.
pub use nekko_js::{js_round, num_signed_zero as num};
