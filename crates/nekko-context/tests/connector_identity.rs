use nekko_context::{AssembleInput, assemble, render_block};
use serde_json::json;

#[test]
fn siblings_with_the_same_title_keep_their_bodies_and_preferences_after_reordering() {
    let a = json!({"id": 11, "origin":"github", "label":"Fix", "body":"One"});
    let b = json!({"id":"12", "origin":"github", "label":"Fix", "body":"Two"});
    let all = assemble(AssembleInput { connector_snippets: vec![a.clone(), b.clone()], ..Default::default() });
    assert_eq!(render_block(&all), "# Fix (github)\nOne\n\n---\n\n# Fix (github)\nTwo");
    assert_ne!(all.items[0].id, all.items[1].id);
    let reordered = assemble(AssembleInput {
        connector_snippets: vec![b.clone(), a.clone()],
        excluded: [all.items[1].id.clone()].into(),
        pinned: [all.items[0].id.clone()].into(),
        ..Default::default()
    });
    assert_eq!(render_block(&reordered), "# Fix (github)\nOne");
    assert!(reordered.items[1].pinned);
    assert!(!reordered.items[0].pinned);
    let hidden = assemble(AssembleInput {
        connector_snippets: vec![a, b],
        excluded: ["conn:github".into()].into(),
        ..Default::default()
    });
    assert_eq!(render_block(&hidden), "");
}

#[test]
fn malformed_ids_do_not_merge_unrelated_rows() {
    let snippets = [Some("same"), Some("same"), None, None]
        .into_iter()
        .enumerate()
        .map(|(i, id)| json!({"id":id,"origin":"test","label":i.to_string(),"body":format!("text{i}")}))
        .collect();
    let block = render_block(&assemble(AssembleInput { connector_snippets: snippets, ..Default::default() }));
    for i in 0..4 {
        assert!(block.contains(&format!("# {i} (test)\ntext{i}")));
    }
}
