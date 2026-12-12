//! The launch guard's sizing (`capacity::launch_need`), held to what llama.cpp
//! itself estimates for Qwen4-35B-A3B UD-IQ2_XXS (`llama-fit-params -ngl 999
//! -ub 2048 --fit off --fit-print on`, b12969, f16 cache, no MTP context):
//!
//! | context | model | context buffers | compute |
//! | --- | --- | --- | --- |
//! | 262,144 | 10,578 MiB | 6,463 MiB | 2,295 MiB |
//! | 542,720 | 10,578 MiB | 13,313 MiB | 4,013 MiB |
//!
//! The context buffers are its KV cache (10 attention layers), its indexer's
//! key cache and the recurrent layers' state (about 63 MiB, not counted here).

use nekko_engine::capacity::{
    KvLayout, LAUNCH_MIN_CONTEXT, LaunchShape, ModelFacts, WeightLayout, largest_launch_context, launch_fits,
    launch_need,
};

const MIB: f64 = 1024.0 * 1024.0;
const GIB: f64 = 1024.0 * MIB;

/// The library row's facts: its first shard's size (the second holds only the
/// per-layer embedding table, which stays in RAM), 41 layers (40 and the MTP
/// head), and the layout read from the header.
fn qwen4(mtp_layer: bool) -> ModelFacts {
    let layers = if mtp_layer { 11.0 } else { 10.0 };
    ModelFacts {
        id: "Qwen4-35B-A3B-UD-IQ2_XXS".into(),
        weights: Some(11_876_524_128.0),
        layers: Some(41.0),
        kv_heads: Some(2.0),
        head_dim: Some(256.0),
        max_context: Some(1_048_576.0),
        kv_layout: Some(KvLayout {
            full_per_token: layers * 1024.0,
            indexer_per_token: layers * 256.0,
            indexer_pool: 4.0,
            ..KvLayout::default()
        }),
        weight_layout: Some(WeightLayout { expert_share: 0.82, ..WeightLayout::default() }),
        kv_f16_only: false,
    }
}

fn shape(ctx: f64, mtp: bool, projector: f64) -> LaunchShape {
    LaunchShape {
        context_tokens: ctx,
        parallel_slots: 1.0,
        kv_cache_dtype: "f16".into(),
        ubatch: 2048.0,
        projector_bytes: projector,
        mtp,
    }
}

#[test]
fn sizes_the_context_as_llama_cpp_does() {
    for (ctx, llama_context, llama_compute) in [(262_144.0, 6463.0, 2295.0), (542_720.0, 13_313.0, 4013.0)] {
        let need = launch_need(&qwen4(false), &shape(ctx, false, 0.0)).unwrap();
        let (kv, compute) = (need.kv / MIB, need.compute / MIB);
        // KV and indexer keys exactly; llama.cpp's figure adds the recurrent state.
        assert_eq!(kv, ctx * (10.0 * 1024.0 + 10.0 * 256.0) * 2.0 / MIB);
        assert!((0.0..=64.0).contains(&(llama_context - kv)), "{ctx}: {kv} MiB against {llama_context}");
        // The compute buffer within a quarter GiB under llama.cpp's.
        assert!((0.0..=256.0).contains(&(llama_compute - compute)), "{ctx}: {compute} MiB against {llama_compute}");
    }
}

#[test]
fn the_load_in_the_issue_does_not_fit_and_is_capped() {
    // #4759: 542,720 tokens, f16, every layer on the GPU, the MTP head drafting
    // and the 861 MiB projector, on a 32 GB card with 30 GiB free (a test input).
    let facts = qwen4(true);
    let free = 30.0 * GIB;
    let asked = shape(542_720.0, true, 902_822_144.0);
    let need = launch_need(&facts, &asked).unwrap();
    assert!(need.total() > free, "{} GiB", need.total() / GIB);
    assert!(!launch_fits(&need, free));

    let ctx = largest_launch_context(&facts, &asked, free).expect("a context that fits");
    assert_eq!(ctx % 256.0, 0.0);
    assert!((LAUNCH_MIN_CONTEXT..542_720.0).contains(&ctx), "{ctx}");
    let at = |c: f64| launch_need(&facts, &LaunchShape { context_tokens: c, ..asked.clone() }).unwrap();
    assert!(launch_fits(&at(ctx), free));
    assert!(!launch_fits(&at(ctx + 256.0), free), "the largest that fits, not a smaller one");
    // The 262,144-token reload measured healthy fits too.
    assert!(ctx >= 262_144.0, "{ctx}");
}

#[test]
fn lookup_tables_stay_off_the_gpu_and_the_projector_goes_on() {
    let mut facts = qwen4(true);
    let base = launch_need(&facts, &shape(32768.0, true, 0.0)).unwrap();
    facts.weight_layout = Some(WeightLayout { table_share: 0.5, ..WeightLayout::default() });
    let tables = launch_need(&facts, &shape(32768.0, true, 0.0)).unwrap();
    assert_eq!(tables.weights, base.weights / 2.0);
    let with_projector = launch_need(&facts, &shape(32768.0, true, 1e9)).unwrap();
    assert_eq!(with_projector.weights, tables.weights + 1e9);
}

#[test]
fn nothing_fits_below_the_smallest_context_and_unknown_facts_say_nothing() {
    let facts = qwen4(true);
    assert_eq!(largest_launch_context(&facts, &shape(542_720.0, true, 0.0), 8.0 * GIB), None);
    assert_eq!(largest_launch_context(&facts, &shape(2048.0, true, 0.0), 30.0 * GIB), None, "under the floor");
    let bare = ModelFacts { weights: Some(1e9), ..ModelFacts::default() };
    assert!(launch_need(&bare, &shape(8192.0, false, 0.0)).is_none());
}
