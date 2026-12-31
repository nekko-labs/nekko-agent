use super::*;
use crate::http::{BoxFut, Response};
use std::sync::Mutex;

struct Stub {
    log: Mutex<Vec<Request>>,
    status: u16,
    body: String,
}

impl Stub {
    fn new(status: u16, body: &str) -> Self {
        Stub { log: Mutex::default(), status, body: body.into() }
    }
    fn calls(&self) -> Vec<Request> {
        self.log.lock().unwrap().clone()
    }
}

impl Http for Stub {
    fn send(&self, req: Request) -> BoxFut<'_, Result<Response, String>> {
        Box::pin(async move {
            self.log.lock().unwrap().push(req);
            Ok(Response { status: self.status, body: self.body.clone(), location: None })
        })
    }
}

fn decode_raw(req: &Request) -> String {
    let j: Value = serde_json::from_str(req.body.as_ref().unwrap()).unwrap();
    String::from_utf8(URL_SAFE_NO_PAD.decode(j["message"]["raw"].as_str().unwrap()).unwrap()).unwrap()
}

fn headers_of(msg: &str) -> Vec<String> {
    msg.split("\r\n\r\n").next().unwrap().split("\r\n").map(str::to_string).collect()
}

fn dir(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("nekko-gmail-compose-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

#[tokio::test]
async fn a_draft_is_created_with_the_one_call_and_answers_its_id() {
    let http = Stub::new(200, r#"{"id":"r-42","message":{"id":"m1"}}"#);
    let params = json!({ "to": "a@b.co, Pat <p@q.org>", "subject": "Hello", "body": "Hi\nthere" });
    let out = run(&http, "gmail.createDraft", "TOKEN-1", "me@x.com", &params, None).await;
    assert_eq!((out.output.as_str(), out.is_error), ("r-42", false));
    let calls = http.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].url, "https://gmail.googleapis.com/gmail/v1/users/me/drafts");
    assert!(calls[0].headers.iter().any(|(k, v)| k == "Authorization" && v == "Bearer TOKEN-1"));
    let msg = decode_raw(&calls[0]);
    assert!(msg.contains("To: a@b.co, \"Pat\" <p@q.org>\r\n") && msg.contains("Subject: Hello\r\n"), "{msg}");
}

#[tokio::test]
async fn sending_sends_exactly_that_draft() {
    let http = Stub::new(200, r#"{"id":"m9","threadId":"t"}"#);
    let out = run(&http, "gmail.sendDraft", "T", "me@x.com", &json!({ "draftId": "r-42" }), None).await;
    assert!(!out.is_error, "{out:?}");
    let calls = http.calls();
    assert_eq!(calls[0].url, "https://gmail.googleapis.com/gmail/v1/users/me/drafts/send");
    assert_eq!(serde_json::from_str::<Value>(calls[0].body.as_ref().unwrap()).unwrap(), json!({ "id": "r-42" }));
    // A draft id is never a place to smuggle a path or a query.
    let bad = run(&http, "gmail.sendDraft", "T", "me@x.com", &json!({ "draftId": "r/../x?y=1" }), None).await;
    assert!(bad.is_error);
    assert_eq!(http.calls().len(), 1);
    let none = run(&http, "gmail.sendDraft", "T", "me@x.com", &json!({}), None).await;
    assert_eq!(none.output, "Draft id is required.");
}

#[test]
fn a_line_break_in_a_subject_or_recipient_cannot_add_a_header() {
    let msg = build_message("a@b.co", "Hi\r\nBcc: evil@x.com\nX-Y: 1", "body", &[]).unwrap();
    let heads = headers_of(&msg);
    assert!(heads.iter().all(|h| !h.starts_with("Bcc:") && !h.starts_with("X-Y:")), "{heads:?}");
    assert!(heads.iter().any(|h| h == "Subject: Hi Bcc: evil@x.com X-Y: 1"), "{heads:?}");
    for to in ["a@b.co\r\nBcc: evil@x.com", "a@b.co\nBcc: e@x.com", "Pat\r\n <a@b.co>", "a@b.co>\r\nBcc: e@x.com"] {
        assert!(build_message(to, "s", "b", &[]).is_err(), "{to:?}");
    }
    // Non-ASCII and long subjects become encoded words, folded, with no stray line breaks.
    let long = format!("Zusammenfassung {} \u{1F600}", "x".repeat(120));
    let msg = build_message("a@b.co", &long, "b", &[]).unwrap();
    let heads = headers_of(&msg);
    assert!(heads.iter().all(|h| h.starts_with(' ') || h.contains(':')), "{heads:?}");
    assert!(heads.iter().all(|h| h.len() <= 78), "{heads:?}");
    assert!(heads.iter().any(|h| h.starts_with("Subject: =?UTF-8?B?")));
    // An attachment name cannot break out of its header either.
    let a = Attachment { name: "x\r\nBcc: e@x.com\".txt".into(), bytes: b"hi".to_vec() };
    let msg = build_message("a@b.co", "s", "b", &[a]).unwrap();
    assert!(!msg.contains("\r\nBcc:"), "{msg}");
    assert!(msg.contains("multipart/mixed"));
}

#[test]
fn a_bad_recipient_is_refused() {
    for to in ["", "  ,; ", "nobody", "a@", "@b.co", "a b@c.co", "<a@b.co"] {
        assert!(recipients(to).is_err(), "{to:?}");
    }
    assert_eq!(recipients("a@b.co; c@d.org\nE <e@f.io>").unwrap().len(), 3);
}

#[test]
fn attachments_come_from_the_folder_and_nowhere_else() {
    let root = dir("root");
    let outside = dir("outside");
    std::fs::write(root.join("report.pdf"), b"%PDF").unwrap();
    std::fs::create_dir_all(root.join("sub")).unwrap();
    std::fs::write(root.join("sub/a.txt"), b"a").unwrap();
    std::fs::write(outside.join("secret.txt"), b"s3cret").unwrap();

    let ok = read_attachments(Some(&root), "report.pdf\n sub/a.txt \n").unwrap();
    assert_eq!(ok.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), vec!["report.pdf", "a.txt"]);
    let abs = root.join("report.pdf");
    assert_eq!(read_attachments(Some(&root), abs.to_str().unwrap()).unwrap().len(), 1);

    // Up and out, absolute elsewhere, and a missing file.
    let up = format!("../{}/secret.txt", outside.file_name().unwrap().to_string_lossy());
    for p in [up.as_str(), outside.join("secret.txt").to_str().unwrap(), "sub/../../x"] {
        assert!(read_attachments(Some(&root), p).is_err(), "{p}");
    }
    assert!(read_attachments(Some(&root), "nope.txt").unwrap_err().contains("not found"));
    // No folder, no attachments; no attachments, no folder needed.
    assert!(read_attachments(None, "report.pdf").is_err());
    assert!(read_attachments(None, "").unwrap().is_empty());
    // A directory is not a file.
    assert!(read_attachments(Some(&root), "sub").unwrap_err().contains("not a file"));

    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(outside.join("secret.txt"), root.join("link.txt")).unwrap();
        std::os::unix::fs::symlink(&outside, root.join("dirlink")).unwrap();
        for p in ["link.txt", "dirlink/secret.txt"] {
            let e = read_attachments(Some(&root), p).unwrap_err();
            assert!(e.contains("outside the automation's folder"), "{p}: {e}");
        }
        // A symlink that stays inside is fine.
        std::os::unix::fs::symlink(root.join("report.pdf"), root.join("inside.pdf")).unwrap();
        assert_eq!(read_attachments(Some(&root), "inside.pdf").unwrap().len(), 1);
    }
    let _ = std::fs::remove_dir_all(&root);
    let _ = std::fs::remove_dir_all(&outside);
}

#[test]
fn attachments_are_capped() {
    let root = dir("cap");
    let big = vec![0u8; (MAX_ATTACHMENT_BYTES as usize) / 2 + 1];
    std::fs::write(root.join("a.bin"), &big).unwrap();
    std::fs::write(root.join("b.bin"), &big).unwrap();
    assert!(read_attachments(Some(&root), "a.bin").is_ok());
    assert!(read_attachments(Some(&root), "a.bin\nb.bin").unwrap_err().contains("over the 5 MB"));
    let many = (0..=MAX_ATTACHMENTS).map(|_| "a.bin").collect::<Vec<_>>().join("\n");
    assert!(read_attachments(Some(&root), &many).is_err());
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn a_failure_names_the_reason_and_never_the_token() {
    for (status, body) in [
        (401, "{}"),
        (403, r#"{"error":{"message":"Insufficient Permission"}}"#),
        (400, r#"{"error":{"message":"Invalid To header"}}"#),
        (500, "<html>"),
    ] {
        let http = Stub::new(status, body);
        let params = json!({ "to": "a@b.co", "subject": "s", "body": "b" });
        let out = run(&http, "gmail.createDraft", "SECRET-TOKEN", "me@x.com", &params, None).await;
        assert!(out.is_error && !out.output.contains("SECRET-TOKEN"), "{out:?}");
        let out = run(&http, "gmail.sendDraft", "SECRET-TOKEN", "me@x.com", &json!({ "draftId": "r1" }), None).await;
        assert!(out.is_error && !out.output.contains("SECRET-TOKEN"), "{out:?}");
    }
    let gone = run(&Stub::new(404, "{}"), "gmail.sendDraft", "T", "me@x.com", &json!({ "draftId": "r1" }), None).await;
    assert!(gone.output.contains("already have been sent or deleted"));
    let denied =
        run(&Stub::new(403, "{}"), "gmail.sendDraft", "T", "me@x.com", &json!({ "draftId": "r1" }), None).await;
    assert!(denied.output.contains("Save drafts and send email"), "{denied:?}");
}

#[tokio::test]
async fn required_fields_are_named_before_anything_is_sent() {
    let http = Stub::new(200, "{}");
    let a = run(&http, "gmail.createDraft", "T", "me@x.com", &json!({ "subject": "s" }), None).await;
    let b = run(&http, "gmail.createDraft", "T", "me@x.com", &json!({ "to": "a@b.co" }), None).await;
    assert_eq!((a.output.as_str(), b.output.as_str()), ("To is required.", "Subject is required."));
    assert!(http.calls().is_empty());
}

#[tokio::test]
async fn the_key_connector_action_runner_never_drafts_or_sends() {
    // `run_action` is what key connectors use; drafting and sending only go through an account's permission.
    let http = Stub::new(200, "{}");
    for op in OPS {
        let out =
            crate::run_action(&http, op, None, &json!({ "to": "a@b.co", "subject": "s", "draftId": "r1" }), &json!({}))
                .await;
        assert!(out.is_error, "{op}");
    }
    assert!(http.calls().is_empty());
}
