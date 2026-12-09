# Creates blank, powered-off guests for an isolated Nekko deployment. Does not install software.
[CmdletBinding(SupportsShouldProcess)]
param([Parameter(Mandatory)][ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9-]{0,39}$')][string]$Name)
$ErrorActionPreference = 'Stop'
$guests = @("$Name-client", "$Name-worker")
# Enumerate rather than suppressing a lookup error: inability to inspect must stop setup.
if (@(Get-VMSwitch | Where-Object Name -eq $Name).Count -or
    @(Get-VM | Where-Object { $_.Name -in $guests }).Count) { throw 'Name already in use. No changes made.' }
if (-not $PSCmdlet.ShouldProcess($Name, 'Create one private switch and two new, powered-off diskless VMs')) { return }
$switch = New-VMSwitch -Name $Name -SwitchType Private
if ($switch.SwitchType -ne 'Private') { throw 'Private switch unavailable; no guests created.' }
foreach ($guest in $guests) {
    $vm = New-VM -Name $guest -Generation 2 -NoVHD -MemoryStartupBytes 2GB -SwitchName $switch.Name
    $nics = @(Get-VMNetworkAdapter -VM $vm)
    if ($vm.State -ne 'Off' -or $nics.Count -ne 1 -or $nics[0].SwitchId -ne $switch.Id) {
        throw "Unexpected topology for $guest. Leave guests off and inspect before use."
    }
}
Write-Output "Created $($guests -join ' and ') on private switch $Name. Guests are off; attach offline install media and disks before use."
