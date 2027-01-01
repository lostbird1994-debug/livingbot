package dev.livingbot.companion.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.livingbot.companion.state.Boot
import dev.livingbot.companion.state.Store

@Composable
fun App(store: Store) {
    Surface(modifier = Modifier.fillMaxSize(), color = Color.White) {
        when (store.boot) {
            Boot.Loading -> LoadingScreen()
            Boot.NeedConnect -> ConnectScreen(store)
            Boot.Ready -> ConnectedApp(store)
        }
    }
}

@Composable
private fun LoadingScreen() {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            CircularProgressIndicator(color = Ink, strokeWidth = 2.dp, modifier = Modifier.height(28.dp))
            Spacer(Modifier.height(14.dp))
            Text("正在连接…", fontSize = 14.sp, color = Ink2)
        }
    }
}

@Composable
private fun ConnectedApp(store: Store) {
    var tab by remember { mutableStateOf(0) }
    var openChat by remember { mutableStateOf<String?>(null) }
    var openApproval by remember { mutableStateOf<String?>(null) }

    val snapshot = store.snapshot

    when {
        openApproval != null && snapshot != null -> ApprovalScreen(
            store = store,
            interactionId = openApproval!!,
            onBack = { openApproval = null },
        )

        openChat != null && snapshot != null -> ChatScreen(
            store = store,
            conversationId = openChat!!,
            onBack = { openChat = null },
        )

        else -> Column(Modifier.fillMaxSize().background(Color.White)) {
            if (store.connectionLost) {
                ConnectionLostStrip()
            }
            Box(Modifier.weight(1f)) {
                if (tab == 0) {
                    ConversationListScreen(
                        store = store,
                        onOpenChat = { openChat = it },
                        onOpenApproval = { openApproval = it },
                    )
                } else {
                    TasksScreen(store)
                }
            }
            BottomBar(tab = tab, onSelect = { tab = it })
        }
    }
}

@Composable
private fun ConnectionLostStrip() {
    Box(
        Modifier
            .fillMaxWidth()
            .background(AmberBg)
            .padding(horizontal = 20.dp, vertical = 8.dp),
    ) {
        Text("连不上 Mac，正在重试…", color = Amber, fontSize = 13.sp, fontWeight = FontWeight.Medium)
    }
}

@Composable
private fun BottomBar(tab: Int, onSelect: (Int) -> Unit) {
    Column(
        Modifier
            .fillMaxWidth()
            .background(Color.White)
            .navigationBarsPadding(),
    ) {
        HorizontalDivider(color = Line)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(60.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            BottomTab("会话", selected = tab == 0, onClick = { onSelect(0) }) {
                ChatTabIcon(if (tab == 0) Ink else Ink3)
            }
            BottomTab("任务", selected = tab == 1, onClick = { onSelect(1) }) {
                TaskTabIcon(if (tab == 1) Ink else Ink3)
            }
        }
    }
}

@Composable
private fun RowScope.BottomTab(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    icon: @Composable () -> Unit,
) {
    Column(
        modifier = Modifier
            .weight(1f)
            .fillMaxSize()
            .clickable(onClick = onClick),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        icon()
        Spacer(Modifier.height(3.dp))
        Text(
            text = label,
            fontSize = 10.sp,
            color = if (selected) Ink else Ink3,
            fontWeight = if (selected) FontWeight.Medium else FontWeight.Normal,
        )
    }
}

@Composable
fun RoundedBlock(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Box(
        modifier = modifier
            .background(SurfaceSoft, RoundedCornerShape(16.dp)),
    ) { content() }
}
