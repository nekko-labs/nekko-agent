import { execFileSync } from 'node:child_process';

// Sample only the disposable server's child and the isolated browser tree.
// Private bytes are committed memory, not a sum of shared working sets.
export async function boardMemory(cdp, browserPid, serverPid) {
  await cdp.send('HeapProfiler.collectGarbage');
  const { usedSize } = await cdp.send('Runtime.getHeapUsage');
  const { nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters');
  const heap = { usedSize, nodes, jsEventListeners };
  if (process.platform !== 'win32') return heap;
  if (![browserPid, serverPid].every(pid => Number.isSafeInteger(pid) && pid > 0)) throw Error('Missing fixture PID');
  const script = `
    $ErrorActionPreference='Stop'
    $rows=Get-CimInstance Win32_Process -Property Name,ProcessId,ParentProcessId,PrivatePageCount,WorkingSetSize
    $engine=@($rows | Where-Object { $_.ParentProcessId -eq ${serverPid} -and $_.Name -ne 'conhost.exe' })
    if ($engine.Count -ne 1) { throw 'Expected one server child' }
    $ids=@(${browserPid})
    do { $children=@($rows | Where-Object { $_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids } | ForEach-Object ProcessId); $ids+=$children } while ($children.Count)
    $browser=$rows | Where-Object { $_.ProcessId -in $ids }
    @{browserPrivate=($browser | Measure-Object PrivatePageCount -Sum).Sum; daemonPrivate=$engine[0].PrivatePageCount; daemonResident=$engine[0].WorkingSetSize} | ConvertTo-Json -Compress
  `;
  const sizes = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, encoding: 'utf8', timeout: 15000 });
  return { ...heap, ...JSON.parse(sizes) };
}
