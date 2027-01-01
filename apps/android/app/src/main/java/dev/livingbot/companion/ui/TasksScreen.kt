package dev.livingbot.companion.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.livingbot.companion.data.TaskItem
import dev.livingbot.companion.state.Store
import kotlinx.coroutines.launch

private val activeStatuses = setOf("running", "queued", "waiting")

@Composable
fun TasksScreen(store: Store) {
    val snapshot = store.snapshot
    if (snapshot == null) return
    val scope = rememberCoroutineScope()
    var cancelTarget by remember { mutableStateOf<TaskItem?>(null) }

    val active = snapshot.tasks.filter { it.status in activeStatuses }.sortedByDescending { it.updatedAt }
    val done = snapshot.tasks
        .filter { it.status !in activeStatuses }
        .sortedByDescending { it.updatedAt }
        .take(12)

    Column(Modifier.fillMaxWidth()) {
        Text(
            text = "任务",
            fontSize = 30.sp,
            fontWeight = FontWeight.SemiBold,
            color = Ink,
            modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 12.dp, bottom = 8.dp),
        )

        LazyColumn(
            modifier = Modifier.fillMaxWidth(),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(
                start = 20.dp, end = 20.dp, bottom = 24.dp,
            ),
        ) {
            item { SectionLabel("正在运行") }
            if (active.isEmpty()) {
                item {
                    Text("现在没有在跑的任务", color = Ink3, fontSize = 14.sp, modifier = Modifier.padding(vertical = 8.dp))
                }
            } else {
                items(active.size) { index ->
                    val task = active[index]
                    RunningTaskCard(
                        task = task,
                        botName = snapshot.botName(task.botId),
                        onCancel = { cancelTarget = task },
                    )
                    Spacer(Modifier.height(10.dp))
                }
            }

            item { Spacer(Modifier.height(16.dp)) }
            item { SectionLabel("最近") }
            items(done.size) { index ->
                val task = done[index]
                DoneTaskRow(task, snapshot.botName(task.botId))
            }
        }
    }

    val target = cancelTarget
    if (target != null) {
        AlertDialog(
            onDismissRequest = { cancelTarget = null },
            containerColor = Color.White,
            title = { Text("取消这个任务？", fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = Ink) },
            text = { Text("取消后这一步的结果不会保存。", fontSize = 14.sp, color = Ink2) },
            confirmButton = {
                TextButton(onClick = {
                    cancelTarget = null
                    scope.launch { store.cancelTask(target.id) }
                }) { Text("确认取消", color = Red, fontWeight = FontWeight.Medium) }
            },
            dismissButton = {
                TextButton(onClick = { cancelTarget = null }) { Text("再等等", color = Ink2) }
            },
        )
    }
}

@Composable
private fun SectionLabel(text: String) {
    Text(
        text = text,
        fontSize = 12.sp,
        fontWeight = FontWeight.Medium,
        color = Ink3,
        modifier = Modifier.padding(top = 6.dp, bottom = 8.dp),
    )
}

@Composable
private fun RunningTaskCard(task: TaskItem, botName: String, onCancel: () -> Unit) {
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(SurfaceSoft)
            .padding(horizontal = 16.dp, vertical = 14.dp),
    ) {
        Text(
            text = task.title.ifBlank { "未命名任务" },
            fontSize = 16.sp,
            fontWeight = FontWeight.SemiBold,
            color = Ink,
            lineHeight = 22.sp,
        )
        Spacer(Modifier.height(8.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            BotAvatar(name = botName, size = 20, corner = 6, textSize = 10)
            Spacer(Modifier.width(7.dp))
            // 绿=在干活（呼吸），琥珀=等你回应，灰=排队
            when (task.status) {
                "running" -> StatusDot(Green, breathing = true)
                "waiting" -> StatusDot(AmberDot)
                else -> StatusDot(Ink3)
            }
            Spacer(Modifier.width(6.dp))
            Text(
                text = "$botName · ${statusLabel(task.status)}",
                fontSize = 13.sp,
                color = Ink2,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Spacer(Modifier.height(12.dp))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text(formatListTime(task.updatedAt), fontSize = 12.5.sp, color = Ink3)
            Text(
                text = "取消",
                fontSize = 13.5.sp,
                fontWeight = FontWeight.Medium,
                color = Red,
                modifier = Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .clickable(onClick = onCancel)
                    .padding(horizontal = 10.dp, vertical = 6.dp),
            )
        }
    }
}

@Composable
private fun DoneTaskRow(task: TaskItem, botName: String) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                text = task.title.ifBlank { "未命名任务" },
                fontSize = 15.sp,
                color = Ink,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                lineHeight = 20.sp,
            )
            Spacer(Modifier.height(2.dp))
            Text(
                text = "$botName · ${statusLabel(task.status)}",
                fontSize = 12.5.sp,
                color = Ink3,
            )
        }
        Spacer(Modifier.width(12.dp))
        Text(formatListTime(task.updatedAt), fontSize = 12.5.sp, color = Ink3)
    }
    Box(
        Modifier
            .fillMaxWidth()
            .height(1.dp)
            .background(Line),
    )
}

private fun statusLabel(status: String): String = when (status) {
    "running" -> "进行中"
    "queued" -> "排队中"
    "waiting" -> "等你回应"
    "completed" -> "已完成"
    "failed" -> "失败"
    "cancelled" -> "已取消"
    else -> status
}
