#!/usr/bin/env python3
"""Offline fixture checks; no real targets, caches or worktrees are touched."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

WRAPPER = Path(__file__).resolve().with_name('storage-pool.py')
# An exec'd stand-in for the build process. Hold the lease until the test says
# to exit, or kill the process to exercise the OS lock's crash behavior.
FAKE = '''#!{python}
import os, sys, time
from pathlib import Path
argv = sys.argv[1:]
if argv[0] == 'locate-project':
    print(Path.cwd() / 'Cargo.toml')
elif '-Vv' in argv or '-vV' in argv:
    print('fixture compiler')
else:
    path = Path(os.environ.get('CARGO_TARGET_DIR', 'target'))
    print(path, flush=True)
    path.mkdir(exist_ok=True)
    (path / 'artifact').write_bytes(b'x' * 16)
    if '--quiet' in argv and path.is_absolute():
        while not (Path.cwd() / 'release').exists():
            time.sleep(0.01)
    sys.exit(int(os.environ.get('FIXTURE_EXIT', 0)))
'''


class Pool(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix='storage-pool-test-')
        self.addCleanup(scratch.cleanup)
        self.base = Path(scratch.name).resolve()
        self.root = self.base / 'pool'
        self.workspace = self.base / 'source'
        self.workspace.mkdir()
        self.bin = self.base / 'bin'
        self.bin.mkdir()
        for name in ('cargo', 'rustc'):
            tool = self.bin / name
            tool.write_text(FAKE.format(python=sys.executable))
            tool.chmod(0o700)
        self.env = {**os.environ, 'PATH': f'{self.bin}:{os.environ["PATH"]}',
                    'CARGO_HOME': str(self.base / 'cargo-home'), 'NEKKO_STORAGE_POOL': str(self.root)}
        for key in list(self.env):
            if key.startswith(('CARGO_', 'RUST')) and key != 'CARGO_HOME':
                del self.env[key]

    def command(self, *args):
        return [sys.executable, str(WRAPPER), *args]

    def call(self, *args, cwd=None, **env):
        return subprocess.run(self.command(*args), capture_output=True, text=True, timeout=15,
                              cwd=cwd or self.workspace, env={**self.env, **env})

    def init(self, slots=2, budget=1024):
        r = self.call('init', '--slots', str(slots), '--budget-bytes', str(budget))
        self.assertEqual(r.returncode, 0, r.stderr)

    def build(self, *args, subcommand='run', evict=False, cwd=None, expected=0, **env):
        r = self.call(subcommand, *(['--evict'] if evict else []), '--', 'build', *args, cwd=cwd, **env)
        self.assertEqual(r.returncode, expected, r.stderr)
        return r

    def leased_build(self):
        p = subprocess.Popen(self.command('run', '--', 'build', '--quiet'), cwd=self.workspace,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=self.env)
        self.addCleanup(p.stdout.close)
        self.addCleanup(p.stderr.close)

        def reap():
            if p.poll() is None:
                p.kill()
            p.wait(timeout=5)

        self.addCleanup(reap)
        # Bounded wait for the fake Cargo, after it acquired and inherited the FD.
        import select
        self.assertTrue(select.select([p.stdout], [], [], 10)[0], 'Cargo did not start')
        path = Path(p.stdout.readline().strip())
        self.assertTrue(path.is_relative_to(self.root), path)
        return p, path

    def test_warm_preference_and_compatibility(self):
        self.init(3)
        warm = self.build('--locked', subcommand='warm')
        self.assertIn('cold slot', warm.stderr)
        reused = self.build('--locked')
        self.assertIn('warm slot', reused.stderr)
        self.assertEqual(reused.stdout, warm.stdout)
        self.assertNotEqual(self.build('--release').stdout, warm.stdout)
        other = self.base / 'other'
        other.mkdir()
        self.assertNotEqual(self.build('--locked', cwd=other).stdout, warm.stdout)
        self.assertIn('fallback:', self.build('--locked', RUSTFLAGS='-C opt-level=1').stderr)

    def test_busy_lease_and_crash_release(self):
        self.init(1)
        process, path = self.leased_build()
        report = json.loads(self.call('status').stdout)
        self.assertTrue(report['slots'][0]['busy'])
        self.assertIn('already leased', self.build('--quiet', evict=True).stderr)
        self.assertIn('fallback:', self.build(evict=True).stderr)
        self.assertTrue(path.is_dir())
        process.kill()
        process.wait(timeout=5)
        (self.workspace / 'release').touch()
        result = self.build('--quiet')
        self.assertIn('warm slot', result.stderr)
        self.assertEqual(result.stdout.strip(), str(path))

    def test_budget_and_lru_only_with_opt_in(self):
        self.init(budget=32)
        older = Path(self.build('--locked').stdout.strip())
        newer = Path(self.build('--release').stdout.strip())
        os.utime(older.parent / 'lease.lock', ns=(0, 0))
        external = self.base / 'keep'
        external.write_text('do not delete')
        (older / 'link').symlink_to(external)
        self.assertIn('fallback:', self.build('--workspace').stderr)
        self.assertTrue((older / 'artifact').exists())
        self.assertTrue((newer / 'artifact').exists())
        result = self.build('--workspace', evict=True)
        self.assertIn('evicted idle slot 0', result.stderr)
        self.assertEqual(Path(result.stdout.strip()), older)
        self.assertFalse((older / 'link').is_symlink())
        self.assertTrue((newer / 'artifact').exists())
        self.assertEqual(external.read_text(), 'do not delete')

    def test_budget_blocks_admission_even_with_empty_slot(self):
        self.init(2, budget=16)
        original = Path(self.build().stdout.strip())
        self.assertIn('byte budget', self.build('--release').stderr)
        report = json.loads(self.call('status').stdout)
        self.assertEqual(report['logicalBytes'], 16)
        self.assertFalse(report['slots'][1]['occupied'])
        self.assertTrue((original / 'artifact').is_file())

    def test_unowned_or_overridden_outputs_are_preserved(self):
        self.root.mkdir()
        sentinel = self.root / 'unowned'
        sentinel.write_text('original')
        self.assertNotEqual(self.call('init').returncode, 0)
        self.assertIn('fallback:', self.build(evict=True).stderr)
        self.assertEqual(sentinel.read_text(), 'original')
        self.root = self.base / 'safe-pool'
        self.env['NEKKO_STORAGE_POOL'] = str(self.root)
        self.init(1)
        explicit = str(self.base / 'explicit')
        self.assertEqual(self.build(CARGO_TARGET_DIR=explicit).stdout.strip(), explicit)
        self.assertIn('fallback:', self.build('--target-dir', explicit).stderr)
        (self.root / '0' / 'target').symlink_to(sentinel)
        self.assertIn('fallback:', self.build(evict=True).stderr)
        self.assertEqual(sentinel.read_text(), 'original')
        self.assertIn('fallback:', self.build(NEKKO_STORAGE_POOL='', FIXTURE_EXIT='47', expected=47).stderr)

    def test_real_cargo_offline_and_benchmark(self):
        if not shutil.which('cargo'):
            self.skipTest('Cargo is not installed')
        (self.workspace / 'Cargo.toml').write_text('[package]\nname = "pool-fixture"\nversion = "0.1.0"\nedition = "2021"\n')
        (self.workspace / 'src').mkdir()
        (self.workspace / 'src' / 'lib.rs').write_text('pub fn value() -> i32 { 42 }\n')
        # Inherit the toolchain selected in the repo, not the scratch directory.
        if shutil.which('rustup'):
            active = subprocess.check_output(['rustup', 'show', 'active-toolchain'],
                                             cwd=WRAPPER.parent.parent, text=True, timeout=5)
            self.env['RUSTUP_TOOLCHAIN'] = active.split()[0]
        self.env['PATH'] = os.environ['PATH']
        self.init(1, budget=64 * 1024**2)
        args = ['build', '--offline', '-v']
        samples = []
        for index in range(6):
            started = time.perf_counter()
            if index % 2 == 0:
                result = subprocess.run(['cargo', *args], capture_output=True, text=True, timeout=30,
                                        cwd=self.workspace,
                                        env={**self.env, 'CARGO_TARGET_DIR': str(self.base / f'cold-{index}')})
                self.assertIn('Compiling pool-fixture', result.stderr)
            else:
                result = self.call('run', '--', *args)
                self.assertIn('cold slot' if index == 1 else 'warm slot', result.stderr)
                self.assertIn('Compiling' if index == 1 else 'Fresh', result.stderr)
            self.assertEqual(result.returncode, 0, result.stderr)
            samples.append(round((time.perf_counter() - started) * 1000))
        self.assertTrue((self.root / '0/target/debug/libpool_fixture.rlib').is_file())
        self.assertFalse((self.workspace / 'target').exists())
        print(f'Offline Cargo fixture, milliseconds: fresh targets {samples[::2]}; pooled {samples[1::2]} (first cold)')

        # Check that the real Cargo invocation (including the rustup shim, if
        # present) keeps the lease while a build script is running.
        (self.workspace / 'build.rs').write_text('''fn main() {
            std::fs::write("started", "").unwrap();
            while !std::path::Path::new("release").exists() {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        }''')
        with subprocess.Popen(self.command('run', '--', *args), cwd=self.workspace, env=self.env,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as build:
            try:
                deadline = time.monotonic() + 15
                while not (self.workspace / 'started').exists() and build.poll() is None and time.monotonic() < deadline:
                    time.sleep(0.02)
                self.assertTrue((self.workspace / 'started').exists(), 'build script did not start')
                self.assertTrue(json.loads(self.call('status').stdout)['slots'][0]['busy'])
            finally:
                (self.workspace / 'release').touch()
                try:
                    _, errors = build.communicate(timeout=15)
                except subprocess.TimeoutExpired:
                    build.kill()
                    raise
            self.assertEqual(build.returncode, 0, errors)


if __name__ == '__main__':
    unittest.main(verbosity=2)
