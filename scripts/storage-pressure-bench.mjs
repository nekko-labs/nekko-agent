#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash, pbkdf2Sync } from 'node:crypto';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { gzipSync, gunzipSync } from 'node:zlib';
import { measureTree } from './storage-pressure.mjs';

const taskCount = 100;
const coldAfter = 10;
const artifactBytes = 64 * 1024;
const digest = (content) => createHash('sha256').update(content).digest('hex');
const taskKey = (task) => task % 13 === 0 ? 'interrupt' : `build-${task % 5}`;

function artifact(task) {
  const key = task % 4 === 0 ? `unique-${task}` : taskKey(task);
  // Mix compressible reports with binary-like deterministic payloads.
  return task % 4 === 0
    ? pbkdf2Sync(key, 'storage-pressure-artifact-v1', 1, artifactBytes, 'sha256')
    : Buffer.alloc(artifactBytes, `fixture report: ${key}\n`);
}

function storeArtifacts(root, mode) {
  fs.mkdirSync(root);
  const snapshots = [{ tasks: 0, ...measureTree(root) }];
  const started = performance.now();
  let compressed = 0;
  let unique = 0;
  for (let task = 0; task < taskCount; task++) {
    const payload = artifact(task);
    const file = path.join(root, String(task));
    if (mode === 'dedup') {
      const hash = digest(payload);
      const blob = path.join(root, hash);
      if (!fs.existsSync(blob)) {
        fs.writeFileSync(blob, payload, { flag: 'wx' });
        unique++;
      }
      fs.writeFileSync(file, hash);
    } else fs.writeFileSync(file, payload);
    if (mode === 'cold-gzip' && task >= coldAfter) {
      const cold = path.join(root, String(task - coldAfter));
      fs.writeFileSync(`${cold}.gz`, gzipSync(fs.readFileSync(cold)), { flag: 'wx' });
      fs.unlinkSync(cold);
      compressed++;
    }
    if ((task + 1) % 10 === 0) snapshots.push({ tasks: task + 1, ...measureTree(root) });
  }
  const writeAndSampleMs = performance.now() - started;
  const restoreStarted = performance.now();
  for (let task = 0; task < taskCount; task++) {
    const file = path.join(root, String(task));
    let payload;
    if (mode === 'dedup') payload = fs.readFileSync(path.join(root, fs.readFileSync(file, 'utf8')));
    else if (mode === 'cold-gzip' && task < taskCount - coldAfter) payload = gunzipSync(fs.readFileSync(`${file}.gz`));
    else payload = fs.readFileSync(file);
    assert.deepEqual(payload, artifact(task), `${mode} restore task ${task}`);
  }
  return { mode, uniquePayloadFiles: mode === 'dedup' ? unique : taskCount,
    compressedFiles: compressed, verifiedRestores: taskCount, writeAndSampleMs,
    restoreAndVerifyMs: performance.now() - restoreStarted, snapshots };
}

const prepare = (key) => pbkdf2Sync(key, 'storage-pressure-prewarm-v1', 12_000, 32, 'sha256');

function replay(root, predictive) {
  fs.mkdirSync(root);
  const slot = path.join(root, 'one-slot');
  const lastSuccessor = new Map();
  let previous, prediction;
  let hits = 0, wrong = 0, attempts = 0, foregroundFills = 0;
  let foregroundMs = 0, prewarmMs = 0, wastedPrewarmMs = 0, slotFillMs = 0;
  const expected = new Map();
  for (let task = 0; task < taskCount; task++) {
    const key = taskKey(task);
    const start = performance.now();
    let result;
    if (prediction === key) {
      result = fs.readFileSync(slot);
      hits++;
    } else {
      result = prepare(key);
      foregroundFills++;
      if (prediction !== undefined) {
        wrong++;
        wastedPrewarmMs += slotFillMs;
      }
    }
    if (prediction !== undefined) fs.unlinkSync(slot);
    foregroundMs += performance.now() - start;
    if (!expected.has(key)) expected.set(key, prepare(key));
    assert.deepEqual(result, expected.get(key));
    if (previous !== undefined) lastSuccessor.set(previous, key);
    // Predict using only transitions observed so far; never warm after the last task.
    prediction = predictive && task + 1 < taskCount ? lastSuccessor.get(key) : undefined;
    if (prediction !== undefined) {
      const warmStart = performance.now();
      fs.writeFileSync(slot, prepare(prediction), { flag: 'wx' });
      slotFillMs = performance.now() - warmStart;
      prewarmMs += slotFillMs;
      attempts++;
    }
    previous = key;
  }
  const retained = measureTree(root);
  assert.equal(retained.files, 0);
  assert.equal(attempts, hits + wrong);
  return { predictive, tasks: taskCount, hits, wrong, attempts, foregroundFills,
    foregroundMs, prewarmMs, wastedPrewarmMs, totalWorkMs: foregroundMs + prewarmMs,
    peakSlotLogicalBytes: attempts ? 32 : 0, finalSlotLogicalBytes: retained.logicalBytes };
}

if (process.argv.length !== 2 || !['darwin', 'linux'].includes(process.platform)) {
  console.error('Run storage-pressure-bench.mjs with no arguments on macOS or Linux.');
  process.exitCode = 2;
} else {
  // Fixed system scratch parent: no caller-provided root, cache, or worktree.
  const scratch = fs.mkdtempSync('/tmp/nekko-storage-pressure-');
  try {
    const artifacts = ['baseline', 'dedup', 'cold-gzip'].map((mode) => storeArtifacts(path.join(scratch, mode), mode));
    const prewarming = [false, true].map((predictive) => replay(path.join(scratch, `prewarm-${predictive}`), predictive));
    console.log(JSON.stringify({ schemaVersion: 1, workload: 'synthetic-storage-v1', taskCount,
      artifactBytes, coldAfter, host: { platform: process.platform, arch: process.arch,
        osRelease: os.release(), node: process.version, zlib: process.versions.zlib }, artifacts, prewarming }, null, 2));
  } finally {
    fs.rmSync(scratch, { recursive: true });
  }
}
