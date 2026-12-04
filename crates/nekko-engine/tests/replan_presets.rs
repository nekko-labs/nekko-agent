//! A download's first preset, written with a q8_0 cache before the engine
//! defaulted to f16 on CUDA (#3825), is planned again; a preset anyone saved
//! is not. Its own test binary: it records an engine backend for the process.

use nekko_engine::acquire::replanned_preset;
use nekko_engine::capacity::{Hardware, set_engine_backend};
use serde_json::{Value, json};

/// 4 GB of weights, 32 layers of 8 KV heads of 128: 64K of f16 cache is 8 GB.
fn model(preset: Value) -> Value {
    json!({ "id": "x", "name": "X", "path": "/m/x.gguf", "sizeBytes": 4294967296u64, "layers": 32,
            "kvHeads": 8, "headDim": 128, "maxContext": 131072, "preset": preset })
}

fn gpu(gb: u64) -> Hardware {
    Hardware::from_value(&json!({
        "devices": [{ "name": "GPU", "totalBytes": gb << 30, "freeBytes": (gb << 30) - (2u64 << 30) }],
        "unified": false, "systemRamTotalBytes": 64u64 << 30, "systemRamFreeBytes": 32u64 << 30,
    }))
}

#[test]
fn only_an_untouched_q8_0_preset_on_a_cuda_engine_is_planned_again() {
    let planned = json!({ "contextTokens": 65536, "kvCacheDtype": "q8_0", "parallelSlots": 1, "gpuLayers": 32,
                          "budgetFraction": 0.9, "draftModelId": "draft/x" });
    let floor = 256.0 * 1024.0 * 1024.0;

    set_engine_backend(Some("metal"));
    assert_eq!(replanned_preset(&model(planned.clone()), Some(&gpu(24)), floor), None, "Metal keeps q8_0");

    set_engine_backend(Some("cuda"));
    let next = replanned_preset(&model(planned.clone()), Some(&gpu(24)), floor).expect("planned again");
    assert_eq!((next["kvCacheDtype"].clone(), next["contextTokens"].clone()), (json!("f16"), json!(65536)));
    assert_eq!(next["draftModelId"], "draft/x", "what else was saved beside the plan is kept");
    assert_eq!(next["budgetFraction"], 0.9, "still the planner's, so a later default change can find it");

    // Saved from the load drawer (no budgetFraction): the user's choice stays.
    let mut saved = planned.clone();
    saved.as_object_mut().unwrap().remove("budgetFraction");
    assert_eq!(replanned_preset(&model(saved), Some(&gpu(24)), floor), None);
    // Already f16, or no preset at all: nothing to do.
    let mut f16 = planned.clone();
    f16["kvCacheDtype"] = json!("f16");
    assert_eq!(replanned_preset(&model(f16), Some(&gpu(24)), floor), None);
    assert_eq!(replanned_preset(&model(Value::Null), Some(&gpu(24)), floor), None);
    // No GPU to plan for.
    assert_eq!(replanned_preset(&model(planned), None, floor), None);
    set_engine_backend(None);
}
