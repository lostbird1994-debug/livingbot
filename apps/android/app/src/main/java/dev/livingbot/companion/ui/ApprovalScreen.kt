package dev.livingbot.companion.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.livingbot.companion.data.Interaction
import dev.livingbot.companion.state.Store
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

@Composable
fun ApprovalScreen(store: Store, interactionId: String, onBack: () -> Unit) {
    val interaction = store.snapshot?.interactions?.firstOrNull { it.id == interactionId }
    val snapshot = store.snapshot
    val scope = rememberCoroutineScope()

    var busy by remember { mutableStateOf(false) }
    var now by remember { mutableStateOf(System.currentTimeMillis()) }

    LaunchedEffect(Unit) {
        while (isActive) {
            now = System.currentTimeMillis()
            delay(1000)
        }
    }

    if (interaction == null) {
        Column(
            modifier = Modifier.fillMaxSize().background(Color.White).navigationBarsPadding(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            Text("这个请求已经处理过了", color = Ink2, fontSize = 15.sp)
            Spacer(Modifier.height(16.dp))
            Box(
                Modifier
                    .clip(RoundedCornerShape(15.dp))
                    .background(Ink)
                    .clickable(onClick = onBack)
                    .padding(horizontal = 28.dp, vertical = 12.dp),
            ) {
                Text("返回", color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.Medium)
            }
        }
        return
    }

    val botName = snapshot?.let { s ->
        val conv = s.conversations.firstOrNull { it.id == interaction.conversationId }
        conv?.botIds?.firstOrNull()?.let { id -> s.bots.firstOrNull { it.id == id }?.name }
    } ?: "Bot"

    fun resolveDecision(decision: String) {
        if (busy) return
        busy = true
        scope.launch {
            val ok = store.resolveDecision(interaction.taskId, interaction.id, decision)
            busy = false
            if (ok) onBack()
        }
    }

    fun resolveAnswer(values: List<String>) {
        val question = interaction.question ?: return
        if (busy) return
        busy = true
        scope.launch {
            val ok = store.resolveAnswer(interaction.taskId, interaction.id, question.id, values)
            busy = false
            if (ok) onBack()
        }
    }

    val remainMs = (interaction.expiresAt - now).coerceAtLeast(0L)
    val remainText = "还剩 ${remainMs / 60000} 分 ${(remainMs / 1000) % 60} 秒"
    val progress = (remainMs / 120_000f).coerceIn(0f, 1f)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.White)
            .navigationBarsPadding(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 6.dp, end = 20.dp, top = 4.dp, bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            BackButton(onClick = onBack)
            Spacer(Modifier.width(2.dp))
            Text("审批", fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = Ink)
        }

        Column(
            modifier = Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
        ) {
            Spacer(Modifier.height(8.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                BotAvatar(name = botName, size = 34, corner = 11, textSize = 15)
                Spacer(Modifier.width(10.dp))
                Text("$botName 想请你决定", fontSize = 13.sp, color = Ink2)
            }

            Spacer(Modifier.height(14.dp))
            Text(
                text = interaction.title,
                fontSize = 23.sp,
                lineHeight = 30.sp,
                fontWeight = FontWeight.SemiBold,
                color = Ink,
            )

            interaction.description?.let { description ->
                Spacer(Modifier.height(10.dp))
                Text(description, fontSize = 15.sp, lineHeight = 23.sp, color = Ink2)
            }

            interaction.command?.let { command ->
                Spacer(Modifier.height(14.dp))
                Text(
                    text = command,
                    fontSize = 13.sp,
                    lineHeight = 19.sp,
                    fontFamily = FontFamily.Monospace,
                    color = Ink,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(SurfaceSoft)
                        .padding(horizontal = 14.dp, vertical = 13.dp),
                )
            }

            val question = interaction.question
            if (question != null) {
                Spacer(Modifier.height(16.dp))
                if (question.options.isNotEmpty()) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        question.options.forEach { option ->
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(15.dp))
                                    .background(SurfaceGrey)
                                    .clickable(enabled = !busy) { resolveAnswer(listOf(option.value)) }
                                    .padding(horizontal = 16.dp, vertical = 15.dp),
                            ) {
                                Text(option.label, fontSize = 15.sp, color = Ink, fontWeight = FontWeight.Medium)
                            }
                        }
                    }
                }
                if (question.options.isEmpty() || question.allowOther) {
                    if (question.options.isNotEmpty()) Spacer(Modifier.height(10.dp))
                    FreeAnswer(
                        busy = busy,
                        placeholder = if (question.options.isEmpty()) "写下你的回答" else "或者写别的…",
                        onSubmit = { resolveAnswer(listOf(it)) },
                    )
                }
            }
        }

        if (interaction.decisions.isNotEmpty()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp)
                    .padding(bottom = 30.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (interaction.expiresAt > 0) {
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(AmberBg)
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                    ) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text("等你决定", color = Amber, fontSize = 12.5.sp, fontWeight = FontWeight.Medium)
                            Text(remainText, color = Amber, fontSize = 12.5.sp, fontWeight = FontWeight.Medium)
                        }
                        Spacer(Modifier.height(8.dp))
                        Box(
                            Modifier
                                .fillMaxWidth()
                                .height(3.dp)
                                .clip(RoundedCornerShape(2.dp))
                                .background(Amber.copy(alpha = 0.16f)),
                        ) {
                            Box(
                                Modifier
                                    .fillMaxWidth(progress)
                                    .height(3.dp)
                                    .clip(RoundedCornerShape(2.dp))
                                    .background(Color(0xFFC97D00)),
                            )
                        }
                    }
                    Spacer(Modifier.height(4.dp))
                }

                if ("allow-once" in interaction.decisions) {
                    PrimaryAction("允许一次", enabled = !busy) { resolveDecision("allow-once") }
                }
                if ("allow-always" in interaction.decisions) {
                    SecondaryAction("始终允许", enabled = !busy) { resolveDecision("allow-always") }
                }
                if ("deny" in interaction.decisions) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(44.dp)
                            .clip(RoundedCornerShape(15.dp))
                            .clickable(enabled = !busy) { resolveDecision("deny") },
                        contentAlignment = Alignment.Center,
                    ) {
                        Text("拒绝", color = Red, fontSize = 15.sp, fontWeight = FontWeight.Medium)
                    }
                }
            }
        }
    }
}

@Composable
private fun FreeAnswer(busy: Boolean, placeholder: String, onSubmit: (String) -> Unit) {
    var answer by remember { mutableStateOf("") }
    Column {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(SurfaceGrey)
                .padding(horizontal = 16.dp),
            contentAlignment = Alignment.CenterStart,
        ) {
            if (answer.isEmpty()) Text(placeholder, color = Ink3, fontSize = 15.sp)
            BasicTextField(
                value = answer,
                onValueChange = { answer = it },
                textStyle = TextStyle(color = Ink, fontSize = 15.sp),
                cursorBrush = SolidColor(Ink),
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
            )
        }
        Spacer(Modifier.height(10.dp))
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(50.dp)
                .clip(RoundedCornerShape(15.dp))
                .background(if (answer.isBlank() || busy) Ink.copy(alpha = 0.35f) else Ink)
                .clickable(enabled = answer.isNotBlank() && !busy) { onSubmit(answer.trim()) },
            contentAlignment = Alignment.Center,
        ) {
            Text("提交", color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
        }
    }
}
