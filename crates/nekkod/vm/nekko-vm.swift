// nekko-vm: one throwaway macOS VM for a CI runner job, on Apple's
// Virtualization.framework (docs/decisions/0022-ci-runners-vm-and-network.md).
// Built by apps/desktop/scripts/stage-daemon.mjs and staged beside nekkod, which
// is the only caller. It is the only binary that carries the
// com.apple.security.virtualization entitlement (nekko-vm.entitlements).
//
// A Linux bundle (config.json "os":"linux") boots Ubuntu's own kernel and initrd
// directly with VZLinuxBootLoader: disk.img is a bare ext4 root filesystem, and
// there is no nvram.bin, EFI store or display (decision 0039).
//
// One JSON object per stdout line.
//   clone --from <bundle> --to <bundle>        {"ok":true} | {"ok":false,"error"} (exit 1)
//   run --bundle <dir> --cpus N --memory-mb M --net-fd 3 [--seed <img>] [--cache <img>] [--stats <img>]
//       [--console <file>] [--first-boot-user U --first-boot-password-file F]
//                                              {"event":"started"}, then
//                                              {"event":"stopped","reason":"guest|signal|error","detail"}
//   restore-image                              {"ok":true,"url","build","version"} | {"ok":false,"error"} (exit 1)
//   install --ipsw <file> --bundle <dir> --disk-gb N
//                                              {"progress":0.5} every 5 s, then {"ok":true} | {"ok":false,"error"} (exit 1)
//   capabilities                               {"firstBoot":true|false}
//   count-vms                                  {"count":N,"macos":M}
//   egress                                     {"physical":{"name","index"}|null,"vpnCarriesDefault",
//                                               "expensive","constrained"} now and on every change
//   host                                       {"thermal":"nominal|fair|serious|critical","lowPowerMode",
//                                               "memoryPressure":"normal|warning|critical","screenLocked"}
//                                              now and on every change
//
// A macOS bundle is a directory with config.json (keys hardwareModel and ecid as
// base64 of the framework's data representations, plus macAddress), disk.img and
// nvram.bin. That is the same file layout Tart uses, so pilot images can be
// shared; no Tart code is used here. A Linux bundle has config.json ("os":"linux"
// and macAddress), disk.img, vmlinux (an uncompressed arm64 Image) and initrd.
import Darwin
import Foundation
import IOKit
import Network
import Virtualization

/// Writes one JSON line with the keys in the order given, as documented above.
func emit(_ pairs: KeyValuePairs<String, Any>) {
    let json = { (v: Any) in String(decoding: try! JSONSerialization.data(withJSONObject: v, options: [.fragmentsAllowed, .withoutEscapingSlashes]), as: UTF8.self) }
    let line = "{" + pairs.map { json($0.key) + ":" + json($0.value) }.joined(separator: ",") + "}\n"
    FileHandle.standardOutput.write(Data(line.utf8))
}

let args = Array(CommandLine.arguments.dropFirst())

func flag(_ name: String) -> String? {
    guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
    return args[i + 1]
}

struct Failure: Error, CustomStringConvertible { let description: String }

/// Whether the bundle's config.json says it is a Linux guest. Anything else is macOS,
/// which is what every bundle made before Linux guests is.
func isLinux(_ bundle: String) -> Bool {
    guard let raw = try? Data(contentsOf: URL(fileURLWithPath: "\(bundle)/config.json")),
          let json = try? JSONSerialization.jsonObject(with: raw) as? [String: Any] else { return false }
    return json["os"] as? String == "linux"
}

/// The files a bundle of that kind must hold; config.json first.
func bundleFiles(linux: Bool) -> [String] {
    linux ? ["config.json", "disk.img", "vmlinux", "initrd"] : ["config.json", "disk.img", "nvram.bin"]
}

// MARK: clone

/// Makes a new bundle from a base image. disk.img and nvram.bin are APFS clones
/// (clonefile), so a 50 GB image costs no space or time until the guest writes,
/// and the source is never opened for writing. The clone gets its own MAC so two
/// VMs from one image never share an address on nekkod's NAT.
func clone() -> Never {
    guard let from = flag("--from"), let to = flag("--to") else {
        emit(["ok": false, "error": "clone needs --from and --to"]); exit(1)
    }
    let fm = FileManager.default
    let names = bundleFiles(linux: isLinux(from))
    if let missing = names.first(where: { !fm.fileExists(atPath: "\(from)/\($0)") }) {
        emit(["ok": false, "error": "\(from) is not a VM bundle: no \(missing)"]); exit(1)
    }
    // mkdir is the existence check: no gap between checking and creating, so
    // the catch below only ever removes a folder this run created.
    if mkdir(to, 0o755) != 0 {
        let e = errno
        emit(["ok": false, "error": e == EEXIST ? "\(to) already exists" : "cannot create \(to): \(String(cString: strerror(e)))"])
        exit(1)
    }
    do {
        for name in names.dropFirst() where clonefile("\(from)/\(name)", "\(to)/\(name)", 0) != 0 {
            throw Failure(description: "clonefile \(name): \(String(cString: strerror(errno))) (the clone must be on the same APFS volume)")
        }
        let raw = try Data(contentsOf: URL(fileURLWithPath: "\(from)/config.json"))
        guard var config = try JSONSerialization.jsonObject(with: raw) as? [String: Any] else {
            throw Failure(description: "config.json is not a JSON object")
        }
        // A saved VM only restores with the address it was saved with. Each VM has a NAT of its own,
        // so two with one address never meet.
        if !CommandLine.arguments.contains("--keep-mac") {
            config["macAddress"] = VZMACAddress.randomLocallyAdministered().string
        }
        let out = try JSONSerialization.data(withJSONObject: config, options: [.sortedKeys, .withoutEscapingSlashes])
        try out.write(to: URL(fileURLWithPath: "\(to)/config.json"), options: .atomic)
    } catch {
        try? fm.removeItem(atPath: to)
        emit(["ok": false, "error": "\(error)"]); exit(1)
    }
    emit(["ok": true]); exit(0)
}

// MARK: count-vms

/// Counts every running Virtualization.framework VM on this Mac, ours or not
/// (`count`), and the macOS guests among them (`macos`). Apple's license allows
/// two macOS guests per Mac. A macOS guest runs an AppleVirtualPlatform identity
/// process beside its VM process; a Linux guest does not (decision 0074).
func countVms() -> Never {
    let size = proc_listallpids(nil, 0)
    var pids = [pid_t](repeating: 0, count: Int(max(size, 0)) + 64)
    let n = proc_listallpids(&pids, Int32(pids.count * MemoryLayout<pid_t>.size))
    var path = [CChar](repeating: 0, count: Int(MAXPATHLEN) * 4)
    var count = 0
    var identities = 0
    for pid in pids.prefix(Int(max(n, 0))) where pid > 0 {
        guard proc_pidpath(pid, &path, UInt32(path.count)) > 0 else { continue }
        let p = String(cString: path)
        if p.hasSuffix("/com.apple.Virtualization.VirtualMachine") { count += 1 }
        if p.hasSuffix("/com.apple.Virtualization.AppleVirtualPlatformIdentity") { identities += 1 }
    }
    emit(["count": count, "macos": min(identities, count)]); exit(0)
}

// MARK: egress

/// Streams the interface job traffic leaves by, for nekkod's NAT to bind every
/// host socket to (IP_BOUND_IF), so no VPN route, split or full tunnel, ever
/// carries it. `physical` comes from a monitor that prohibits `.other`
/// (tunnels): its first available wifi, wired or cellular interface, or null.
/// `vpnCarriesDefault`: the default path leads with a tunnel (a full-tunnel
/// VPN or an exit node), which pauses the runner unless the user allows jobs
/// out directly. Runs until nekkod goes away.
func egress() -> Never {
    let queue = DispatchQueue(label: "egress")
    let physical = NWPathMonitor(prohibitedInterfaceTypes: [.other])
    let all = NWPathMonitor()
    var physicalPath: NWPath?
    var defaultPath: NWPath?
    var last = ""
    func report() {
        guard let p = physicalPath, let d = defaultPath else { return }
        let nic = p.availableInterfaces.first { [.wifi, .wiredEthernet, .cellular].contains($0.type) }
        let pairs: KeyValuePairs<String, Any> = [
            "physical": nic.map { ["name": $0.name, "index": $0.index] as [String: Any] } ?? NSNull(),
            "vpnCarriesDefault": d.availableInterfaces.first?.type == .other,
            "expensive": p.isExpensive,
            "constrained": p.isConstrained,
        ]
        let line = pairs.map { "\($0.key)=\($0.value)" }.joined()
        if line != last { last = line; emit(pairs) }
    }
    physical.pathUpdateHandler = { physicalPath = $0; report() }
    all.pathUpdateHandler = { defaultPath = $0; report() }
    physical.start(queue: queue)
    all.start(queue: queue)
    // Reparented means nekkod is gone; nothing else would end this process.
    let parent = getppid()
    let watch = DispatchSource.makeTimerSource(queue: queue)
    watch.schedule(deadline: .now() + 1, repeating: 1)
    watch.setEventHandler { if getppid() != parent { exit(0) } }
    watch.resume()
    withExtendedLifetime((physical, all, watch)) { dispatchMain() }
}

// MARK: host

/// Streams the Mac's thermal state, Low Power Mode, memory pressure and whether its
/// screen is locked for the runner: ProcessInfo and its change notifications, a memory pressure
/// dispatch source for changes, and kern.memorystatus_vm_pressure_level
/// (1 normal, 2 warning, 4 critical) for the current level, and the I/O Registry's
/// IOConsoleLocked. Each is also
/// re-read every second, so a missed notification costs at most a second.
/// Runs until nekkod goes away.
func host() -> Never {
    let queue = DispatchQueue(label: "host")
    var last = ""
    func pressure() -> String {
        var level: Int32 = 0
        var size = MemoryLayout<Int32>.size
        // Unreadable or unknown: exit, so nekkod treats the host state as unknown (holds new VMs only).
        guard sysctlbyname("kern.memorystatus_vm_pressure_level", &level, &size, nil, 0) == 0 else { exit(1) }
        switch level {
        case 1: return "normal"
        case 2: return "warning"
        case 4: return "critical"
        default: exit(1)
        }
    }
    /// macOS keeps the key of a saved VM out of reach while the screen is locked.
    func locked() -> Bool {
        let root = IORegistryGetRootEntry(kIOMainPortDefault)
        defer { IOObjectRelease(root) }
        // Absent until someone has logged in, when the key is out of reach too.
        return IORegistryEntryCreateCFProperty(root, "IOConsoleLocked" as CFString, nil, 0)?.takeRetainedValue() as? Bool ?? true
    }
    func report() {
        let thermal: String
        switch ProcessInfo.processInfo.thermalState {
        case .nominal: thermal = "nominal"
        case .fair: thermal = "fair"
        case .serious: thermal = "serious"
        case .critical: thermal = "critical"
        // Unknown: exit, so nekkod treats the host state as unknown (holds new VMs only).
        @unknown default: exit(1)
        }
        let pairs: KeyValuePairs<String, Any> = [
            "thermal": thermal,
            "lowPowerMode": ProcessInfo.processInfo.isLowPowerModeEnabled,
            "memoryPressure": pressure(),
            "screenLocked": locked(),
        ]
        let line = pairs.map { "\($0.key)=\($0.value)" }.joined()
        if line != last { last = line; emit(pairs) }
    }
    let ops = OperationQueue()
    ops.underlyingQueue = queue
    let names = [ProcessInfo.thermalStateDidChangeNotification, Notification.Name.NSProcessInfoPowerStateDidChange]
    let observers = names.map { NotificationCenter.default.addObserver(forName: $0, object: nil, queue: ops) { _ in report() } }
    let memory = DispatchSource.makeMemoryPressureSource(eventMask: [.normal, .warning, .critical], queue: queue)
    memory.setEventHandler { report() }
    memory.resume()
    queue.async { report() }
    // Reparented means nekkod is gone; nothing else would end this process.
    let parent = getppid()
    let watch = DispatchSource.makeTimerSource(queue: queue)
    watch.schedule(deadline: .now() + 1, repeating: 1)
    watch.setEventHandler { if getppid() != parent { exit(0) }; report() }
    watch.resume()
    withExtendedLifetime((observers, memory, watch)) { dispatchMain() }
}

// MARK: run

/// Builds the VM from a bundle and the flags. CPU and memory come from nekkod
/// (the runner settings), never from config.json, so an image cannot ask for
/// more of the host than the user gave it.
///
/// Deliberately absent, because the guest runs untrusted CI jobs and must not
/// reach the host by any path but nekkod's filtered NAT:
/// - no directory sharing (VZSharedDirectoryConfiguration): it would expose host files;
/// - no clipboard, serial console, audio or USB: each is a host channel the job does not need;
/// - no keyboard or pointing device, and no VZVirtualMachineView: nobody drives the guest.
///
/// One display device is present (see below) only because a macOS guest does not boot without one.
/// A Linux guest gets none.
func makeConfiguration(bundle: String, cpus: Int, memoryMB: UInt64, netFd: Int32?, console: String? = nil) throws -> VZVirtualMachineConfiguration {
    let fm = FileManager.default
    let linux = isLinux(bundle)
    for name in bundleFiles(linux: linux) where !fm.fileExists(atPath: "\(bundle)/\(name)") {
        throw Failure(description: "\(bundle) is not a VM bundle: no \(name)")
    }
    let raw = try Data(contentsOf: URL(fileURLWithPath: "\(bundle)/config.json"))
    guard let json = try JSONSerialization.jsonObject(with: raw) as? [String: Any] else {
        throw Failure(description: "config.json is not a JSON object")
    }
    guard let mac = (json["macAddress"] as? String).flatMap({ VZMACAddress(string: $0) }) else {
        throw Failure(description: "config.json has no usable macAddress")
    }
    let config = VZVirtualMachineConfiguration()
    if linux {
        config.platform = VZGenericPlatformConfiguration()
        let loader = VZLinuxBootLoader(kernelURL: URL(fileURLWithPath: "\(bundle)/vmlinux"))
        loader.initialRamdiskURL = URL(fileURLWithPath: "\(bundle)/initrd")
        // Fixed here, never read from the bundle. The image has no EFI partition, so
        // its /boot/efi mount is masked; hvc0 is the virtio console below.
        loader.commandLine = "console=hvc0 root=LABEL=cloudimg-rootfs rw systemd.mask=boot-efi.mount"
        config.bootLoader = loader
    } else {
        try macPlatform(config, json: json, bundle: bundle)
    }
    try finishConfiguration(config, bundle: bundle, cpus: cpus, memoryMB: memoryMB, netFd: netFd, mac: mac, console: console, linux: linux)
    return config
}

/// A macOS guest's platform, boot loader and the identity config.json carries.
func macPlatform(_ config: VZVirtualMachineConfiguration, json: [String: Any], bundle: String) throws {
    guard let modelData = (json["hardwareModel"] as? String).flatMap({ Data(base64Encoded: $0) }),
          let model = VZMacHardwareModel(dataRepresentation: modelData) else {
        throw Failure(description: "config.json has no usable hardwareModel")
    }
    guard model.isSupported else { throw Failure(description: "this Mac cannot run the image's hardware model") }
    guard let ecidData = (json["ecid"] as? String).flatMap({ Data(base64Encoded: $0) }),
          let ecid = VZMacMachineIdentifier(dataRepresentation: ecidData) else {
        throw Failure(description: "config.json has no usable ecid")
    }
    let platform = VZMacPlatformConfiguration()
    platform.hardwareModel = model
    platform.machineIdentifier = ecid
    platform.auxiliaryStorage = VZMacAuxiliaryStorage(contentsOf: URL(fileURLWithPath: "\(bundle)/nvram.bin"))
    config.platform = platform
    config.bootLoader = VZMacOSBootLoader()
}

/// Everything both kinds share: size, disks, the NAT network, the console.
func finishConfiguration(
    _ config: VZVirtualMachineConfiguration, bundle: String, cpus: Int, memoryMB: UInt64, netFd: Int32?,
    mac: VZMACAddress, console: String?, linux: Bool
) throws {
    let cpuRange = VZVirtualMachineConfiguration.minimumAllowedCPUCount...VZVirtualMachineConfiguration.maximumAllowedCPUCount
    guard cpuRange.contains(cpus) else { throw Failure(description: "--cpus must be in \(cpuRange)") }
    let memory = memoryMB * 1024 * 1024
    let memoryRange = VZVirtualMachineConfiguration.minimumAllowedMemorySize...VZVirtualMachineConfiguration.maximumAllowedMemorySize
    guard memoryRange.contains(memory) else {
        throw Failure(description: "--memory-mb must be in \(memoryRange.lowerBound >> 20)...\(memoryRange.upperBound >> 20)")
    }
    config.cpuCount = cpus
    config.memorySize = memory

    // The clone's own disk, read-write; the seed (the job's single-use runner
    // config) read-only, so the guest cannot alter what the host handed it; the
    // cache read-write, shared by nothing else while this VM runs; the stats disk
    // read-write and raw: the guest writes its usage samples there and nekkod reads
    // the bytes after the VM stops, never mounting it.
    var disks = [(path: "\(bundle)/disk.img", readOnly: false)]
    if let seed = flag("--seed") { disks.append((seed, true)) }
    if let cache = flag("--cache") { disks.append((cache, false)) }
    if let stats = flag("--stats") { disks.append((stats, false)) }
    config.storageDevices = try disks.map {
        let attachment = try VZDiskImageStorageDeviceAttachment(url: URL(fileURLWithPath: $0.path), readOnly: $0.readOnly)
        return VZVirtioBlockDeviceConfiguration(attachment: attachment)
    }

    // The guest's only network: raw Ethernet frames on a datagram socket whose
    // other end is nekkod's userspace NAT, which forwards to public addresses only.
    // `install` has none: the installer needs no network.
    if let netFd {
        let network = VZVirtioNetworkDeviceConfiguration()
        network.macAddress = mac
        let attachment = VZFileHandleNetworkDeviceAttachment(fileHandle: FileHandle(fileDescriptor: netFd, closeOnDealloc: false))
        attachment.maximumTransmissionUnit = 1500
        network.attachment = attachment
        config.networkDevices = [network]
    }

    // A display device with no view and no input devices. A macOS guest does
    // not boot without a graphics device (with none it spins at boot and never
    // brings up its network). Nothing attaches a VZVirtualMachineView, so no
    // frame of the guest's screen ever reaches the host.
    if !linux {
        let graphics = VZMacGraphicsDeviceConfiguration()
        graphics.displays = [VZMacGraphicsDisplayConfiguration(widthInPixels: 1024, heightInPixels: 768, pixelsPerInch: 72)]
        config.graphicsDevices = [graphics]
    }

    if let console { config.serialPorts = [try consolePort(console)] }

    config.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]
    config.memoryBalloonDevices = [VZVirtioTraditionalMemoryBalloonDeviceConfiguration()]
    try config.validate()
}

/// The most of the guest's console `--console` keeps.
let consoleLimit = 1 << 20

/// The start of the limit holds the start of the console (the runner's setup, the job's first
/// steps); the rest holds the latest output, so a job that fails after a long build still shows
/// why. A marker between them says how much was dropped.
let consoleHead = 256 << 10

/// Keeps the start of the console and a sliding window of its end, inside `consoleLimit` bytes.
/// The window is rewritten to the file at most once a second and when the helper finishes, so a
/// killed helper loses at most the last second.
final class ConsoleLog {
    private let fd: Int32
    private let limit: Int
    private let head: Int
    private var written = 0
    private var tail = Data()
    private var dropped = 0
    private var flushedAt = Date.distantPast
    private let lock = NSLock()

    init(fd: Int32, limit: Int = consoleLimit, head: Int = consoleHead) {
        self.fd = fd
        self.limit = limit
        self.head = head
    }

    private var tailLimit: Int { limit - head - 128 }

    func add(_ input: Data) {
        lock.lock()
        defer { lock.unlock() }
        var data = input
        if written < head {
            let part = data.prefix(head - written)
            pwriteAll(Data(part), at: written)
            written += part.count
            data = Data(data.dropFirst(part.count))
        }
        guard !data.isEmpty else { return }
        tail.append(data)
        if tail.count > tailLimit {
            dropped += tail.count - tailLimit
            tail = Data(tail.suffix(tailLimit))
        }
        if Date().timeIntervalSince(flushedAt) >= 1 { flushLocked() }
    }

    func flush() {
        lock.lock()
        defer { lock.unlock() }
        flushLocked()
    }

    private func flushLocked() {
        flushedAt = Date()
        guard written >= head, !tail.isEmpty else { return }
        let marker = dropped > 0 ? "\n[\(dropped) bytes of the console were dropped here]\n" : ""
        let body = Data(marker.utf8) + tail
        pwriteAll(body, at: head)
        ftruncate(fd, off_t(head + body.count))
    }

    private func pwriteAll(_ data: Data, at offset: Int) {
        data.withUnsafeBytes { raw in
            var done = 0
            while done < raw.count {
                let n = pwrite(fd, raw.baseAddress! + done, raw.count - done, off_t(offset + done))
                if n <= 0 { return }
                done += n
            }
        }
    }
}

/// The console being written, flushed when the helper finishes.
var activeConsole: ConsoleLog?

/// The guest's serial console, written to a new file at `path`. The guest is not trusted: the file
/// never grows past `consoleLimit` (the start of the output and a window of its end), so the guest
/// can neither fill the host's disk nor stall on a full pipe. Only text leaves the guest this way;
/// nothing goes in.
func consolePort(_ path: String) throws -> VZVirtioConsoleDeviceSerialPortConfiguration {
    let fd = open(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
    guard fd >= 0 else { throw Failure(description: "cannot create \(path): \(String(cString: strerror(errno)))") }
    let log = ConsoleLog(fd: fd)
    activeConsole = log
    let pipe = Pipe()
    pipe.fileHandleForReading.readabilityHandler = { h in
        let data = h.availableData
        if data.isEmpty { h.readabilityHandler = nil; log.flush(); return }
        log.add(data)
    }
    keep.append(pipe)
    let port = VZVirtioConsoleDeviceSerialPortConfiguration()
    port.attachment = VZFileHandleSerialPortAttachment(fileHandleForReading: nil, fileHandleForWriting: pipe.fileHandleForWriting)
    return port
}

var finished = false
/// What `install` must hold until it exits: dropping the VM, installer or timer ends the install.
var keep: [Any] = []

/// Reports the stop once and exits. Exiting this process also ends the VM: the
/// framework's VM process belongs to us and goes when we go.
func finish(_ reason: String, _ detail: String, code: Int32) -> Never {
    if !finished {
        finished = true
        emit(["event": "stopped", "reason": reason, "detail": detail])
    }
    activeConsole?.flush()
    exit(code)
}

/// True while nekkod still holds the other end of the network socket. getpeername
/// neither reads nor clears anything, so it cannot steal a frame from the
/// framework, and a datagram socket gives no EOF event to wait on.
func peerConnected(_ fd: Int32) -> Bool {
    var addr = sockaddr_storage()
    var len = socklen_t(MemoryLayout<sockaddr_storage>.size)
    return withUnsafeMutablePointer(to: &addr) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getpeername(fd, $0, &len) == 0 }
    }
}

final class Delegate: NSObject, VZVirtualMachineDelegate {
    var signalled = false
    func guestDidStop(_ vm: VZVirtualMachine) {
        finish(signalled ? "signal" : "guest", "the guest shut down", code: 0)
    }
    func virtualMachine(_ vm: VZVirtualMachine, didStopWithError error: Error) {
        finish("error", "\(error)", code: 1)
    }
    func virtualMachine(_ vm: VZVirtualMachine, networkDevice: VZNetworkDevice, attachmentWasDisconnectedWithError error: Error) {
        stopForLostNetwork(vm)
    }
}

/// nekkod is gone (it exited or restarted), so nobody supervises this VM any
/// more: stop it hard and exit rather than leave an orphan guest running.
func stopForLostNetwork(_ vm: VZVirtualMachine) {
    let detail = "nekkod closed the network socket"
    guard vm.canStop else { finish("error", detail, code: 1) }
    vm.stop { _ in finish("error", detail, code: 1) }
}

func run() -> Never {
    guard let bundle = flag("--bundle"), let cpus = flag("--cpus").flatMap({ Int($0) }),
          let memoryMB = flag("--memory-mb").flatMap({ UInt64($0) }), let netFd = flag("--net-fd").flatMap({ Int32($0) }) else {
        finish("error", "run needs --bundle, --cpus, --memory-mb and --net-fd", code: 1)
    }
    // Read and deleted before anything can fail, so the password never outlives this call.
    var firstBoot: (user: String, password: String)?
    if let user = flag("--first-boot-user") {
        guard let file = flag("--first-boot-password-file"), let password = try? String(contentsOfFile: file, encoding: .utf8) else {
            finish("error", "--first-boot-user needs a readable --first-boot-password-file", code: 1)
        }
        unlink(file)
        firstBoot = (user, password.trimmingCharacters(in: .whitespacesAndNewlines))
    }
    let config: VZVirtualMachineConfiguration
    do {
        config = try makeConfiguration(bundle: bundle, cpus: cpus, memoryMB: memoryMB, netFd: netFd, console: flag("--console"))
    } catch {
        finish("error", "\(error)", code: 1)
    }
    guard peerConnected(netFd) else { finish("error", "--net-fd \(netFd) is not a connected socket", code: 1) }

    // The framework requires the VM to live on one queue; main, run by dispatchMain.
    let vm = VZVirtualMachine(configuration: config)
    let delegate = Delegate()
    vm.delegate = delegate

    // SIGTERM asks the guest to shut down cleanly, then pulls the plug after 20 s.
    signal(SIGTERM, SIG_IGN)
    let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
    term.setEventHandler {
        delegate.signalled = true
        if vm.canRequestStop, (try? vm.requestStop()) != nil {
            DispatchQueue.main.asyncAfter(deadline: .now() + 20) {
                vm.stop { _ in finish("signal", "the guest did not shut down within 20 s", code: 0) }
            }
        } else if vm.canStop {
            vm.stop { _ in finish("signal", "stopped before the guest was up", code: 0) }
        } else {
            finish("signal", "stopped before the VM started", code: 0)
        }
    }
    term.resume()

    let watch = DispatchSource.makeTimerSource(queue: .main)
    watch.schedule(deadline: .now() + 1, repeating: 1)
    watch.setEventHandler { if !peerConnected(netFd) { stopForLostNetwork(vm) } }
    watch.resume()

    // With --save-to: SIGUSR2 pauses the VM while the Mac is busy, SIGCONT lets it go on, and SIGUSR1
    // writes its memory there and exits. The disk stays as the guest left it, so the two together are
    // the saved VM.
    let saver = flag("--save-to").map { Saver(vm: vm, url: URL(fileURLWithPath: $0)) }
    let asks: [(Int32, Saver.Goal)] = [(SIGUSR1, .save), (SIGUSR2, .pause), (SIGCONT, .run)]
    let signals = asks.map { number, goal in
        signal(number, SIG_IGN)
        let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
        source.setEventHandler { saver?.go(goal) }
        source.resume()
        return source
    }

    if let from = flag("--restore") {
        restore(vm, from: URL(fileURLWithPath: from))
    } else if let firstBoot {
        startWithFirstBoot(vm, user: firstBoot.user, password: firstBoot.password)
    } else {
        vm.start { result in
            switch result {
            case .success: emit(["event": "started"])
            case .failure(let error): finish("error", "\(error)", code: 1)
            }
        }
    }
    withExtendedLifetime((vm, delegate, term, watch, signals)) { dispatchMain() }
}

/// Moves a VM being made into a saved one towards the last goal it was given. A pause or a resume
/// takes a moment, so each one looks at the goal again when it ends.
final class Saver {
    enum Goal { case run, pause, save }
    private let vm: VZVirtualMachine
    private let url: URL
    private var goal = Goal.run

    init(vm: VZVirtualMachine, url: URL) {
        (self.vm, self.url) = (vm, url)
    }

    func go(_ goal: Goal) {
        self.goal = goal
        settle()
    }

    private func settle() {
        switch (goal, vm.state) {
        case (.pause, .running), (.save, .running):
            vm.pause { paused in
                if case .failure(let error) = paused { finish("error", "cannot pause the VM: \(error)", code: 1) }
                self.settle()
            }
        case (.run, .paused):
            vm.resume { resumed in
                if case .failure(let error) = resumed { finish("error", "cannot resume the VM: \(error)", code: 1) }
                self.settle()
            }
        case (.save, .paused):
            vm.saveMachineStateTo(url: url) { error in
                if let error { finish("error", "cannot save the VM: \(error)", code: 1) }
                finish("saved", "", code: 0)
            }
        default: break
        }
    }
}

/// Starts from a state `--save-to` wrote. Any failure ends the helper: nekkod then boots a VM
/// the normal way.
func restore(_ vm: VZVirtualMachine, from url: URL) {
    vm.restoreMachineStateFrom(url: url) { error in
        if let error { finish("error", "cannot restore the saved VM: \(error)", code: 1) }
        vm.resume { resumed in
            switch resumed {
            case .success: emit(["event": "started"])
            case .failure(let error): finish("error", "cannot resume the saved VM: \(error)", code: 1)
            }
        }
    }
}

/// An image build's first boot, with no window and no Setup Assistant: creates
/// the admin, logs it in automatically and turns Remote Login on. Job VMs never
/// reach this (decision 0038). The framework reads these options only on a macOS 27
/// host and guest. The compiler check is the macOS 27 SDK, so an older SDK still builds.
func startWithFirstBoot(_ vm: VZVirtualMachine, user: String, password: String) {
    #if compiler(>=6.4)
    if #available(macOS 27, *) {
        do {
            let provisioning = VZMacGuestProvisioningOptions()
            provisioning.fullName = "Nekko Build"
            provisioning.username = user
            provisioning.password = password
            provisioning.logsInAutomatically = true
            provisioning.enablesRemoteLogin = true
            let options = VZMacOSVirtualMachineStartOptions()
            try options.setGuestProvisioning(provisioning)
            vm.start(options: options) { error in
                if let error { finish("error", "\(error)", code: 1) }
                emit(["event": "started"])
            }
        } catch {
            finish("error", "\(error)", code: 1)
        }
        return
    }
    #endif
    finish("error", "Update this Mac to macOS 27 to set it up here.", code: 1)
}

// MARK: capabilities

/// Whether this binary can do a first boot, which only the macOS 27 SDK allows.
/// nekkod asks before it spends a 25 GB download finding out.
func capabilities() -> Never {
    #if compiler(>=6.4)
    emit(["firstBoot": true])
    #else
    emit(["firstBoot": false])
    #endif
    exit(0)
}

// MARK: restore-image

/// Apple's newest restore image for this Mac. Here, not in nekkod, because the
/// catalog call fails without the virtualization entitlement.
func restoreImage() -> Never {
    VZMacOSRestoreImage.fetchLatestSupported { result in
        switch result {
        case .success(let image):
            let v = image.operatingSystemVersion
            emit([
                "ok": true, "url": image.url.absoluteString, "build": image.buildVersion,
                "version": "\(v.majorVersion).\(v.minorVersion).\(v.patchVersion)",
            ])
            exit(0)
        case .failure(let error):
            emit(["ok": false, "error": "\(error)"])
            exit(1)
        }
    }
    dispatchMain()
}

// MARK: install

/// Makes a new bundle from an Apple restore image with VZMacOSInstaller: a sparse
/// disk, fresh identifiers, and a headless install with no network. The bundle
/// must not exist; a failed install leaves its folder for nekkod to delete.
func install() -> Never {
    guard let ipsw = flag("--ipsw"), let bundle = flag("--bundle"), let gb = flag("--disk-gb").flatMap({ UInt64($0) }) else {
        emit(["ok": false, "error": "install needs --ipsw, --bundle and --disk-gb"]); exit(1)
    }
    let url = URL(fileURLWithPath: ipsw)
    let parent = getppid()
    VZMacOSRestoreImage.load(from: url) { loaded in
        DispatchQueue.main.async {
            do {
                let image = try loaded.get()
                guard let req = image.mostFeaturefulSupportedConfiguration, req.hardwareModel.isSupported else {
                    throw Failure(description: "this Mac cannot install this restore image")
                }
                guard mkdir(bundle, 0o755) == 0 else {
                    throw Failure(description: "cannot create \(bundle): \(String(cString: strerror(errno)))")
                }
                let fd = open("\(bundle)/disk.img", O_RDWR | O_CREAT | O_EXCL, 0o644)
                guard fd >= 0, ftruncate(fd, off_t(gb * 1_000_000_000)) == 0 else {
                    throw Failure(description: "cannot create disk.img: \(String(cString: strerror(errno)))")
                }
                close(fd)
                _ = try VZMacAuxiliaryStorage(creatingStorageAt: URL(fileURLWithPath: "\(bundle)/nvram.bin"), hardwareModel: req.hardwareModel, options: [])
                let json: [String: Any] = [
                    "version": 1, "os": "darwin", "arch": "arm64", "diskFormat": "raw",
                    "cpuCount": 4, "cpuCountMin": req.minimumSupportedCPUCount,
                    "memorySize": 8_589_934_592, "memorySizeMin": req.minimumSupportedMemorySize,
                    "display": ["width": 1024, "height": 768],
                    "macAddress": VZMACAddress.randomLocallyAdministered().string,
                    "hardwareModel": req.hardwareModel.dataRepresentation.base64EncodedString(),
                    "ecid": VZMacMachineIdentifier().dataRepresentation.base64EncodedString(),
                ]
                try JSONSerialization.data(withJSONObject: json, options: [.sortedKeys, .withoutEscapingSlashes])
                    .write(to: URL(fileURLWithPath: "\(bundle)/config.json"))
                let config = try makeConfiguration(bundle: bundle, cpus: 4, memoryMB: 8192, netFd: nil)
                let vm = VZVirtualMachine(configuration: config)
                let installer = VZMacOSInstaller(virtualMachine: vm, restoringFromImageAt: url)
                let tick = DispatchSource.makeTimerSource(queue: .main)
                tick.schedule(deadline: .now() + 5, repeating: 5)
                tick.setEventHandler { emit(["progress": installer.progress.fractionCompleted]) }
                tick.resume()
                // Reparented means nekkod is gone; nothing else would end this process.
                let watch = DispatchSource.makeTimerSource(queue: .main)
                watch.schedule(deadline: .now() + 1, repeating: 1)
                watch.setEventHandler { if getppid() != parent { exit(1) } }
                watch.resume()
                keep = [vm, installer, tick, watch]
                installer.install { result in
                    switch result {
                    case .success: emit(["ok": true]); exit(0)
                    case .failure(let error): emit(["ok": false, "error": "\(error)"]); exit(1)
                    }
                }
            } catch {
                emit(["ok": false, "error": "\(error)"]); exit(1)
            }
        }
    }
    dispatchMain()
}

switch args.first {
case "clone": clone()
case "run": run()
case "capabilities": capabilities()
case "restore-image": restoreImage()
case "install": install()
case "count-vms": countVms()
case "egress": egress()
case "host": host()
default:
    emit(["ok": false, "error": "usage: nekko-vm clone|run|capabilities|restore-image|install|count-vms|egress|host"])
    exit(1)
}
