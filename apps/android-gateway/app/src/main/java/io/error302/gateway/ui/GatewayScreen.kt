package io.error302.gateway.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import io.error302.gateway.domain.GatewayStatusSnapshot
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@Composable
fun GatewayScreen(vm: GatewayViewModel = viewModel()) {
    val state by vm.state.collectAsState()
    val snap = state.snapshot

    Scaffold(
        topBar = {
            Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
                Text("error302 Gateway", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                Text(
                    when {
                        snap == null -> "Loading…"
                        !snap.paired -> "Not paired"
                        snap.paused -> "Paused"
                        snap.connected -> "Connected"
                        else -> "Disconnected"
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (snap?.connected == true && snap.paired && !snap.paused) Color(0xFF0B6B4F) else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        bottomBar = {
            NavigationBar {
                GatewayTab.entries.forEach { tab ->
                    NavigationBarItem(
                        selected = state.tab == tab,
                        onClick = { vm.selectTab(tab) },
                        icon = { Text(tab.label().take(1)) },
                        label = { Text(tab.label(), style = MaterialTheme.typography.labelSmall) },
                    )
                }
            }
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (state.message.isNotBlank()) {
                Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer)) {
                    Text(state.message, modifier = Modifier.padding(12.dp))
                }
            }
            when (state.tab) {
                GatewayTab.OVERVIEW -> OverviewTab(snap, vm, state)
                GatewayTab.ACTIVITY -> ActivityTab(snap, vm, state)
                GatewayTab.NETWORK -> NetworkTab(snap, vm, state)
                GatewayTab.PAIRING -> PairingTab(snap, vm, state)
                GatewayTab.SECURITY -> SecurityTab(snap, vm, state)
                GatewayTab.DIAGNOSTICS -> DiagnosticsTab(snap, vm, state)
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}

private fun GatewayTab.label(): String = when (this) {
    GatewayTab.OVERVIEW -> "Overview"
    GatewayTab.ACTIVITY -> "Activity"
    GatewayTab.NETWORK -> "Network"
    GatewayTab.PAIRING -> "Pairing"
    GatewayTab.SECURITY -> "Security"
    GatewayTab.DIAGNOSTICS -> "Diagnostics"
}

private val timeFormat = SimpleDateFormat("HH:mm:ss, d MMM", Locale.getDefault())

private fun fmtTime(ms: Long?): String = if (ms == null) "—" else timeFormat.format(Date(ms))

@Composable
private fun StatCard(label: String, value: String) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.padding(14.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(label, style = MaterialTheme.typography.bodyMedium)
            Text(value, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
        }
    }
}

@Composable
private fun OverviewTab(snap: GatewayStatusSnapshot?, vm: GatewayViewModel, state: GatewayUiState) {
    val selectedSim = snap?.sims?.firstOrNull { it.subscriptionId == snap.selectedSubscriptionId } ?: snap?.sims?.firstOrNull()
    StatCard("Status", if (snap == null) "—" else if (!snap.paired) "Not paired" else if (snap.paused) "Paused" else if (snap.connected) "Connected" else "Disconnected")
    StatCard("Device", snap?.deviceName ?: "—")
    StatCard("SIM", selectedSim?.let { "${it.displayName} · ${it.carrierName}" } ?: "No SIM detected")
    StatCard("Network", snap?.networkName?.ifBlank { "—" } ?: "—")
    StatCard("Battery", snap?.batteryLevel?.let { "$it%${if (snap.charging) " (charging)" else ""}" } ?: "—")
    StatCard("Last heartbeat", fmtTime(snap?.lastHeartbeatAtMs))
    StatCard("Server", snap?.serverUrl ?: "—")
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Switch(checked = snap?.paused == true, onCheckedChange = { vm.setPaused(it) })
        Text(if (snap?.paused == true) "Paused — no messages will be claimed" else "Running — claiming messages")
    }
    OutlinedButton(onClick = { vm.refresh() }, modifier = Modifier.fillMaxWidth()) { Text("Refresh") }
    if (snap != null && !snap.smsPermissionGranted) {
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer)) {
            Text(
                "SMS permission is not granted. This gateway cannot send until you allow it in system settings.",
                modifier = Modifier.padding(12.dp),
            )
        }
    }
}

@Composable
private fun ActivityTab(snap: GatewayStatusSnapshot?, vm: GatewayViewModel, state: GatewayUiState) {
    val c = snap?.counters
    StatCard("Queued on this device", c?.queuedLocal?.toString() ?: "0")
    StatCard("Submitted to radio", c?.submitted?.toString() ?: "0")
    StatCard("Delivered (confirmed)", c?.delivered?.toString() ?: "0")
    StatCard("Failed", c?.failed?.toString() ?: "0")
    StatCard("Uncertain (not resent)", c?.unknown?.toString() ?: "0")
    Text("Submitted means the phone handed the message to the network. Only a delivery report counts as delivered.", style = MaterialTheme.typography.bodySmall)
    if (!snap?.recentErrors.isNullOrEmpty()) {
        Text("Recent errors", style = MaterialTheme.typography.titleSmall)
        snap!!.recentErrors.forEach { error ->
            Card(modifier = Modifier.fillMaxWidth()) {
                Text(error, modifier = Modifier.padding(12.dp), style = MaterialTheme.typography.bodySmall)
            }
        }
    }
    OutlinedButton(onClick = { vm.reconcileNow() }, modifier = Modifier.fillMaxWidth()) { Text("Check uncertain jobs") }
}

@Composable
private fun NetworkTab(snap: GatewayStatusSnapshot?, vm: GatewayViewModel, state: GatewayUiState) {
    Text("SIM subscriptions", style = MaterialTheme.typography.titleMedium)
    if (snap?.sims.isNullOrEmpty()) {
        Text("No SIM found, or phone-state permission is not granted. Allow the permission so the gateway can show your SIMs.")
    }
    snap?.sims?.forEach { sim ->
        Card(modifier = Modifier.fillMaxWidth()) {
            Row(modifier = Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(sim.displayName, fontWeight = FontWeight.SemiBold)
                    Text("${sim.carrierName} · ${sim.numberMasked}", style = MaterialTheme.typography.bodySmall)
                    if (sim.isDefaultSmsSubscription) Text("Default SMS SIM", style = MaterialTheme.typography.bodySmall)
                }
                TextButton(onClick = { vm.selectSubscription(sim.subscriptionId) }) {
                    Text(if (snap.selectedSubscriptionId == sim.subscriptionId) "Selected" else "Use this SIM")
                }
            }
        }
    }
    if ((snap?.sims?.size ?: 0) > 1) {
        OutlinedButton(onClick = { vm.selectSubscription(null) }, modifier = Modifier.fillMaxWidth()) {
            Text("Use default SMS SIM")
        }
    }
    Spacer(Modifier.height(8.dp))
    StatCard("Network", snap?.networkName?.ifBlank { "—" } ?: "—")
    var limitText by remember { mutableStateOf((snap?.let { 200 }.toString())) }
    OutlinedTextField(
        value = limitText,
        onValueChange = { limitText = it.filter(Char::isDigit) },
        label = { Text("Daily sending limit (messages)") },
        modifier = Modifier.fillMaxWidth(),
        singleLine = true,
    )
    Button(onClick = { limitText.toIntOrNull()?.let(vm::setDailyLimit) }, modifier = Modifier.fillMaxWidth()) {
        Text("Save daily limit")
    }
    Text("The server also enforces its own limit. This value is a local safeguard.", style = MaterialTheme.typography.bodySmall)
}

@Composable
private fun PairingTab(snap: GatewayStatusSnapshot?, vm: GatewayViewModel, state: GatewayUiState) {
    if (snap?.paired == true) {
        StatCard("Paired device", snap.deviceName)
        StatCard("Server", snap.serverUrl)
        Text("This phone is paired as a sending gateway. To move to a new server, enter the new address and secret below.")
    }
    OutlinedTextField(
        value = state.pairingUrl,
        onValueChange = vm::onPairingUrlChange,
        label = { Text("Connect server address") },
        placeholder = { Text("https://your-server/connect") },
        modifier = Modifier.fillMaxWidth(),
        singleLine = true,
    )
    OutlinedTextField(
        value = state.pairingName,
        onValueChange = vm::onPairingNameChange,
        label = { Text("Device name (optional)") },
        placeholder = { Text("error302 Gateway — Office phone") },
        modifier = Modifier.fillMaxWidth(),
        singleLine = true,
    )
    OutlinedTextField(
        value = state.pairingSecret,
        onValueChange = vm::onPairingSecretChange,
        label = { Text("Device secret from admin console") },
        modifier = Modifier.fillMaxWidth(),
        singleLine = true,
        isError = state.pairingError.isNotBlank(),
        supportingText = { if (state.pairingError.isNotBlank()) Text(state.pairingError) },
    )
    Button(onClick = vm::savePairing, enabled = !state.busy, modifier = Modifier.fillMaxWidth()) {
        Text(if (state.busy) "Pairing…" else "Pair this device")
    }
    if (snap?.paired == true) {
        OutlinedButton(onClick = vm::unpair, modifier = Modifier.fillMaxWidth()) { Text("Unpair this device") }
    }
    Text(
        "Steps: 1) In error302 Connect admin, create a gateway pairing. 2) Copy the one-time device secret. 3) Paste it here. The secret is stored encrypted on this phone only.",
        style = MaterialTheme.typography.bodySmall,
    )
}

@Composable
private fun SecurityTab(snap: GatewayStatusSnapshot?, vm: GatewayViewModel, state: GatewayUiState) {
    StatCard("SMS permission", if (snap?.smsPermissionGranted == true) "Granted" else "Not granted")
    StatCard("Phone-state permission", if (snap?.phoneStatePermissionGranted == true) "Granted" else "Not granted")
    StatCard("Device secret", if (snap?.paired == true) "Stored (encrypted)" else "Not set")
    StatCard("Local job ledger", "Encrypted at rest")
    Text("This app requests only SEND_SMS and READ_PHONE_STATE. It never reads contacts, call logs or your personal messages.")
    Text("All traffic goes over HTTPS to the Connect server. The phone needs no public address.")
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Switch(checked = snap?.paused == true, onCheckedChange = { vm.setPaused(it) })
        Text("Pause gateway (admin kill-switch mirror)")
    }
    Button(onClick = { vm.setPaused(true) }, modifier = Modifier.fillMaxWidth()) { Text("Pause now") }
    OutlinedButton(onClick = vm::unpair, modifier = Modifier.fillMaxWidth()) { Text("Revoke pairing on this device") }
}

@Composable
private fun DiagnosticsTab(snap: GatewayStatusSnapshot?, vm: GatewayViewModel, state: GatewayUiState) {
    StatCard("App version", vm.appVersion())
    StatCard("Server", snap?.serverUrl ?: "—")
    StatCard("Last heartbeat", fmtTime(snap?.lastHeartbeatAtMs) + if ((snap?.lastHeartbeatError ?: "").isNotBlank()) " (${snap?.lastHeartbeatError})" else "")
    StatCard("SIMs detected", snap?.sims?.size?.toString() ?: "0")
    StatCard("Selected SIM id", snap?.selectedSubscriptionId?.toString() ?: "Default")
    StatCard("Battery", snap?.batteryLevel?.toString() ?: "—")
    Button(onClick = vm::testHeartbeat, enabled = !state.busy, modifier = Modifier.fillMaxWidth()) {
        Text("Send test heartbeat")
    }
    OutlinedButton(onClick = vm::reconcileNow, modifier = Modifier.fillMaxWidth()) {
        Text("Reconcile uncertain jobs")
    }
    OutlinedButton(onClick = vm::clearLocalJobs, modifier = Modifier.fillMaxWidth()) {
        Text("Clear local job ledger")
    }
    Text(
        "If messages do not arrive: check the SIM has airtime, the phone is not in airplane mode, SMS permission is granted, and this gateway shows Connected above.",
        style = MaterialTheme.typography.bodySmall,
    )
}
