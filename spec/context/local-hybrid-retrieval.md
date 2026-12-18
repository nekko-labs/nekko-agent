---
title: Local hybrid retrieval experiment
area: context
---

# Local hybrid retrieval experiment

Implemented as an opt-in library and example for Bench, not active in chat. No settings, background indexing, downloads, or network access. Only pass material authorized for one workspace and session. Discard the index on permission or snapshot changes. Use qualified unique IDs and a single encoder revision per index.

Build with cargo build -p nekko-context --example retrieve. Send one JSON object per line via stdin. Insert or replace a document with id, text and optional vector. Submit query and optional vector for up to three IDs. With exact:true get just the ID or null to avoid embedding a known call. No documents are persisted. This is a trusted local diagnostic, not a public protocol.

The ranker prioritizes explicit calls, then combines length-normalized lexical overlap and positive cosine similarity using reciprocal ranks. Missing or incompatible vectors contribute no score. Exhaustive search targets small snapshots. No confidence calibration, deletion handling or large-repository performance claim. See nekko-labs/nekko-bench#4 for results and limitations before adoption.
