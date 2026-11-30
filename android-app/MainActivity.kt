package com.localdrop.app

import android.Manifest
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import kotlinx.coroutines.launch
import java.util.UUID

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val client = TransferClient(applicationContext)

        setContent {
            val scope = rememberCoroutineScope()
            var pcAddress by remember { mutableStateOf("192.168.1.42:3000") }
            var connectedPcName by remember { mutableStateOf<String?>(null) }
            var errorMessage by remember { mutableStateOf<String?>(null) }
            val transfers = remember { mutableStateListOf<TransferProgress>() }

            val permissionLauncher = rememberLauncherForActivityResult(
                ActivityResultContracts.RequestMultiplePermissions()
            ) { /* Permissions requested for Android 10+ media access */ }

            LaunchedEffect(Unit) {
                val perms = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    arrayOf(
                        Manifest.permission.READ_MEDIA_IMAGES,
                        Manifest.permission.READ_MEDIA_VIDEO,
                        Manifest.permission.READ_MEDIA_AUDIO
                    )
                } else {
                    arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
                }
                permissionLauncher.launch(perms)
            }

            val filePickerLauncher = rememberLauncherForActivityResult(
                ActivityResultContracts.OpenMultipleDocuments()
            ) { uris ->
                val baseUrl = "http://${pcAddress.removePrefix("http://").trim()}"
                uris.forEach { uri ->
                    val id = UUID.randomUUID().toString()
                    scope.launch {
                        client.uploadFileToPc(baseUrl, uri, id) { progress ->
                            val idx = transfers.indexOfFirst { it.id == progress.id }
                            if (idx >= 0) transfers[idx] = progress else transfers.add(0, progress)
                        }
                    }
                }
            }

            fun attachLiveSync(baseUrl: String) {
                client.connectWebSocket(
                    baseUrl = baseUrl,
                    onDevicesUpdate = { /* Peer list updated */ },
                    onTransferUpdate = { progress ->
                        runOnUiThread {
                            val idx = transfers.indexOfFirst { it.id == progress.id }
                            if (idx >= 0) transfers[idx] = progress else transfers.add(0, progress)
                        }
                    },
                    onDisconnected = {
                        runOnUiThread { connectedPcName = null }
                    }
                )
            }

            val qrLauncher = rememberLauncherForActivityResult(ScanContract()) { result ->
                result.contents?.let { scanned ->
                    pcAddress = scanned.removePrefix("http://").substringBefore("/?")
                    scope.launch {
                        val baseUrl = "http://$pcAddress"
                        client.checkConnection(baseUrl)
                            .onSuccess {
                                connectedPcName = it
                                errorMessage = null
                                attachLiveSync(baseUrl)
                            }
                            .onFailure { errorMessage = it.message }
                    }
                }
            }

            Surface(
                modifier = Modifier.fillMaxSize().background(Color(0xFF090D16)),
                color = Color(0xFF090D16)
            ) {
                Column(modifier = Modifier.fillMaxSize().padding(20.dp)) {
                    Text("LOCALDROP", color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(16.dp))

                    Card(colors = CardDefaults.cardColors(containerColor = Color(0xFF111827))) {
                        Column(Modifier.fillMaxWidth().padding(16.dp)) {
                            Text(
                                text = if (connectedPcName != null) "Connected · $connectedPcName ($pcAddress)" else "Disconnected",
                                color = if (connectedPcName != null) Color(0xFF60A5FA) else Color(0xFF94A3B8),
                                fontWeight = FontWeight.SemiBold
                            )
                            Spacer(Modifier.height(10.dp))
                            OutlinedTextField(
                                value = pcAddress,
                                onValueChange = { pcAddress = it },
                                label = { Text("Windows PC IP : Port") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )
                            Spacer(Modifier.height(10.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(
                                    onClick = {
                                        scope.launch {
                                            val baseUrl = "http://${pcAddress.removePrefix("http://").trim()}"
                                            client.checkConnection(baseUrl)
                                                .onSuccess {
                                                    connectedPcName = it
                                                    errorMessage = null
                                                    attachLiveSync(baseUrl)
                                                }
                                                .onFailure { errorMessage = it.message }
                                        }
                                    },
                                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF2563EB))
                                ) { Text("Connect") }

                                OutlinedButton(onClick = {
                                    qrLauncher.launch(ScanOptions().setPrompt("Scan LocalDrop QR on Windows PC"))
                                }) { Text("Scan QR") }

                                if (connectedPcName != null) {
                                    TextButton(onClick = {
                                        client.disconnectWebSocket()
                                        connectedPcName = null
                                    }) { Text("Disconnect") }
                                }
                            }
                            errorMessage?.let {
                                Spacer(Modifier.height(8.dp))
                                Text(it, color = Color(0xFFF87171), fontSize = 13.sp)
                            }
                        }
                    }

                    Spacer(Modifier.height(16.dp))

                    Button(
                        onClick = {
                            filePickerLauncher.launch(arrayOf("video/*", "audio/*", "image/*", "application/pdf", "*/*"))
                        },
                        enabled = connectedPcName != null,
                        modifier = Modifier.fillMaxWidth().height(56.dp),
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF2563EB))
                    ) {
                        Text("SEND FILES TO PC", fontWeight = FontWeight.Bold)
                    }

                    Spacer(Modifier.height(16.dp))
                    Text("Transfers", color = Color(0xFF94A3B8), fontSize = 14.sp, fontWeight = FontWeight.Medium)
                    Spacer(Modifier.height(8.dp))

                    LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(transfers, key = { it.id }) { item ->
                            Card(colors = CardDefaults.cardColors(containerColor = Color(0xFF111827))) {
                                Row(
                                    Modifier.fillMaxWidth().padding(14.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Column(Modifier.weight(1f)) {
                                        Text(item.filename, color = Color.White, maxLines = 1)
                                        Text("${item.status} · ${item.percentage}%", color = Color(0xFF94A3B8), fontSize = 12.sp)
                                    }
                                    if (item.status == "transferring") {
                                        TextButton(onClick = { client.cancelTransfer(item.id) }) {
                                            Text("Cancel", color = Color(0xFFF87171))
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
