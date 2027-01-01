#!/usr/bin/env python3
"""Opt-in, checkout-local compatibility keys for owned Cargo target slots."""

import argparse
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tomllib


class Unavailable(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise Unavailable(reason)


def private(path, kind, device=None):
    info = path.lstat()
    require(kind(info.st_mode) and info.st_uid == os.getuid()
            and not info.st_mode & 0o077 and (device is None or info.st_dev == device),
            f"unsafe pool entry: {path}")
    return info


def identity(info):
    return [info.st_dev, info.st_ino]


def save(path, value):
    with path.open("x", encoding="utf-8") as stream:
        json.dump(value, stream)


def read(path, device):
    private(path, stat.S_ISREG, device)
    return json.loads(path.read_text(encoding="utf-8"))


def lock(path, stack, device):
    import fcntl

    expected = private(path, stat.S_ISREG, device)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    stack.callback(os.close, fd)
    require(identity(expected) == identity(os.fstat(fd)), "lock file changed")
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return None
    return fd


def probe(command):
    return subprocess.check_output(command, stderr=subprocess.DEVNULL, timeout=5)


# Limit pooling to ordinary compiling commands. In particular, never redirect
# explicit output/config paths or route cargo run/install/clean into the pool.
SWITCHES = set("--no-run --release --workspace --all-targets --all-features "
               "--no-default-features --lib --bins --tests --examples --benches "
               "--locked --offline --frozen --quiet -q --verbose -v -vv".split())
VALUES = set("--profile --target --package -p --features -F --exclude --bin --test "
             "--example --bench --jobs -j --color --message-format".split())


def compatibility(argv):
    toolchain = argv[:1] if argv and argv[0].startswith("+") else []
    args = argv[len(toolchain):]
    require(args and args[0] in {"build", "check", "test"}, "unsupported Cargo command")
    bare = set()
    pending = iter(args[1:])
    for token in pending:
        option, equals, value = token.partition("=")
        if option in VALUES:
            value = value if equals else next(pending, "")
            require(value and not value.startswith("-"), "unsupported Cargo option value")
            if option == "--target":
                require(re.fullmatch(r"[\w-]+", value), "custom target path")
        else:
            require(token in SWITCHES, "unsupported Cargo option")
            bare.add(token)
    require(args[0] != "test" or "--no-run" in bare, "test requires --no-run")
    env = os.environ
    require(not {"CARGO_TARGET_DIR", "CARGO_BUILD_TARGET_DIR", "CARGO_BUILD_BUILD_DIR",
                 "RUST_TARGET_PATH"} & env.keys(), "explicit build directory or custom targets")
    cwd = Path.cwd()
    cargo_home = Path(env.get("CARGO_HOME", Path.home() / ".cargo")).resolve()
    cargo = ["cargo", *toolchain]
    manifest = Path(os.fsdecode(probe([*cargo, "locate-project", "--workspace",
                                       "--message-format", "plain"]).rstrip(b"\n"))).resolve()
    configs = []
    for directory in [cargo_home, *(p / ".cargo" for p in (cwd, *cwd.parents))]:
        for name in ("config", "config.toml"):
            path = directory / name
            if path.exists():
                data = path.read_bytes()
                config = tomllib.loads(data.decode())
                require("include" not in config and not {"target-dir", "build-dir"}
                        & config.get("build", {}).keys(), "custom Cargo configuration paths")
                configs.append((str(path), hashlib.sha256(data).hexdigest()))
    tracked_env = {k: v for k, v in env.items() if k.startswith(("RUST", "CARGO_BUILD_",
                   "CARGO_PROFILE_", "CARGO_TARGET_", "CC_", "CXX_", "AR_")) or k in
                   {"PATH", "CARGO_ENCODED_RUSTFLAGS", "CC", "CXX", "AR", "CFLAGS", "CXXFLAGS",
                    "SDKROOT", "MACOSX_DEPLOYMENT_TARGET"}}
    compiler = env.get("RUSTC", "rustc")
    fingerprint = [str(cwd), identity(cwd.stat()), str(manifest), identity(manifest.parent.stat()),
                   str(cargo_home), argv, configs, tracked_env,
                   probe([*cargo, "-Vv"]).hex(),
                   probe([compiler, *([] if "RUSTC" in env else toolchain), "-vV"]).hex()]
    key = hashlib.sha256(json.dumps(fingerprint, sort_keys=True).encode()).hexdigest()
    return key, (cwd, manifest.parent, cargo_home)


def logical_bytes(path, device):
    total, directories = 0, [path]
    while directories:
        with os.scandir(directories.pop()) as entries:
            for entry in entries:
                try:
                    info = entry.stat(follow_symlinks=False)
                except FileNotFoundError:  # A live Cargo process renamed a file.
                    continue
                require(info.st_dev == device, "nested filesystem in pool")
                if stat.S_ISDIR(info.st_mode):
                    directories.append(entry.path)
                elif stat.S_ISREG(info.st_mode):
                    total += info.st_size
    return total


def refuse_mounts(path):
    # st_dev catches different filesystems; Linux bind mounts can share st_dev.
    if sys.platform == "linux":
        for line in Path("/proc/self/mountinfo").read_text().splitlines():
            mount = re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), line.split()[4])
            if Path(mount).is_relative_to(path):
                raise Unavailable("mount inside eviction candidate")
    else:
        require(not path.is_mount(), "mounted eviction candidate")


def limits(slots, budget):
    require(type(slots) is int and 1 <= slots <= 16 and type(budget) is int and budget > 0,
            "use 1–16 slots and a positive byte budget")


def initialize(root, slots, budget):
    limits(slots, budget)
    root.mkdir(mode=0o700)  # Exclusive creation; never adopt an existing directory.
    (root / "schedule.lock").touch(exist_ok=False)
    for index in range(slots):
        slot = root / str(index)
        slot.mkdir(mode=0o700)
        (slot / "lease.lock").touch(exist_ok=False)
    save(root / "pool-v1.json", {"root": identity(root.stat()), "slots": slots, "budget": budget})


def snapshot(root, stack):
    info = private(root, stat.S_ISDIR)
    device = info.st_dev
    config = read(root / "pool-v1.json", device)
    require(config["root"] == identity(info), "pool root changed")
    limits(config["slots"], config["budget"])
    require(lock(root / "schedule.lock", stack, device) is not None, "scheduler busy")
    slots = []
    for index in range(config["slots"]):
        slot = root / str(index)
        private(slot, stat.S_ISDIR, device)
        lease = slot / "lease.lock"
        fd = lock(lease, stack, device)
        target = slot / "target"
        meta = slot / "target.json"
        key, size = None, 0
        if os.path.lexists(target) or os.path.lexists(meta):
            owned = read(meta, device)
            require(owned["target"] == identity(private(target, stat.S_ISDIR, device)),
                    "target directory changed")
            key, size = owned["key"], logical_bytes(target, device)
        slots.append(dict(index=index, fd=fd, key=key, size=size, target=target, meta=meta,
                          used=lease.stat().st_mtime_ns))
    return config["budget"], slots


def schedule(budget, slots, key, evict):
    size = sum(s["size"] for s in slots)
    idle = sorted((s for s in slots if s["fd"] is not None), key=lambda s: s["used"])
    victims = []
    while True:
        warm = next((s for s in reversed(idle) if s["key"] == key), None)
        empty = next((s for s in idle if s["key"] is None), None)
        if size < budget and (warm or empty):
            return warm or empty, victims
        victim = next((s for s in idle if s["key"] is not None), None)
        require(evict and victim is not None, "no available slot within the byte budget")
        victims.append(victim.copy())
        size -= victim["size"]
        victim.update(key=None, size=0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=os.environ.get("NEKKO_STORAGE_POOL"))
    commands = parser.add_subparsers(dest="command", required=True)
    init = commands.add_parser("init")
    init.add_argument("--slots", type=int, default=3)
    init.add_argument("--budget-bytes", type=int, default=20 * 1024**3)
    commands.add_parser("status")
    for name in ("run", "warm"):
        command = commands.add_parser(name)
        command.add_argument("--evict", action="store_true")
        command.add_argument("cargo", nargs=argparse.REMAINDER)
    options = parser.parse_args()
    build = options.command in {"run", "warm"}
    argv = options.cargo if build else []
    argv = argv[1:] if argv[:1] == ["--"] else argv
    if build and not argv:
        parser.error("expected Cargo arguments after --")
    try:
        root = options.root
        require(root is not None, "no pool root configured")
        require(sys.platform in {"darwin", "linux"} and os.getuid() != 0
                and shutil.rmtree.avoids_symlink_attacks, "unsupported platform or account")
        require(root.is_absolute() and root == root.resolve(), "use a canonical absolute pool path")
        if options.command == "init":
            os.umask(0o077)
            initialize(root, options.slots, options.budget_bytes)
            return 0
        if build:
            key, protected = compatibility(argv)
            require(not any(root.is_relative_to(p) or p.is_relative_to(root) for p in protected),
                    "pool overlaps workspace or Cargo home")
        with ExitStack() as stack:
            budget, slots = snapshot(root, stack)
            if not build:
                print(json.dumps({"budgetBytes": budget, "logicalBytes": sum(s["size"] for s in slots),
                                  "slots": [{"slot": s["index"], "busy": s["fd"] is None,
                                             "occupied": s["key"] is not None, "bytes": s["size"]}
                                            for s in slots]}, indent=2))
                return 0
            require(not any(s["key"] == key and s["fd"] is None for s in slots),
                    "compatible slot is already leased")
            selected, victims = schedule(budget, slots, key, options.evict)
            for victim in victims:
                refuse_mounts(victim["target"])
            for victim in victims:
                shutil.rmtree(victim["target"])
                victim["meta"].unlink()
                print(f"storage-pool: evicted idle slot {victim['index']}", file=sys.stderr)
            target = selected["target"]
            hit = selected["key"] == key
            if not hit:
                target.mkdir(mode=0o700)
                old_mask = os.umask(0o077)
                try:
                    save(selected["meta"], {"target": identity(target.stat()), "key": key})
                finally:
                    os.umask(old_mask)
            os.utime(selected["fd"], None)
            # Duplicate only the selected lease. ExitStack closes every other FD,
            # including the scheduler lock, before Cargo replaces this process.
            lease = os.dup(selected["fd"])
        try:
            os.set_inheritable(lease, True)
            env = {**os.environ, "CARGO_TARGET_DIR": str(target), "CARGO_BUILD_BUILD_DIR": str(target)}
            print(f"storage-pool: {'warm' if hit else 'cold'} slot {selected['index']}", file=sys.stderr)
            os.execvpe("cargo", ["cargo", *argv], env)
        except BaseException:
            os.close(lease)
            raise
    except (Unavailable, ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as error:
        print(f"storage-pool: {'fallback: ' if build else ''}{error}", file=sys.stderr)
        if not build:
            return 1
    try:
        os.execvp("cargo", ["cargo", *argv])
    except OSError as error:
        print(f"storage-pool: {error}", file=sys.stderr)
        return 127


if __name__ == "__main__":
    sys.exit(main())
